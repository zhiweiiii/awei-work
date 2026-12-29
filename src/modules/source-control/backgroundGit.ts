import { errorMessage } from "@/lib/errorMessage";
import { type GitStatusSnapshot, native } from "@/lib/native";
import { pathIdentity } from "@/lib/pathIdentity";
import { invalidateRepoDiffs } from "@/modules/editor/lib/diffCache";
import { emitEvent } from "@/modules/events";
import { runTask } from "@/modules/tasks";
import { create } from "zustand";
import { assertNotCancelled, cancellable } from "./cancellable";

/**
 * Commits and pushes that outlive the panel: they keep going when the user
 * switches project or closes the sidebar, and report through the task bar.
 */

export type GitTarget = { repoRoot: string; name: string };

type Stage = "committing" | "pushing";
type Stages = Readonly<Record<Stage, ReadonlySet<string>>>;
type Report = (detail: string) => void;

const useStages = create<Stages>(() => ({
  committing: new Set(),
  pushing: new Set(),
}));

function includesAny(set: ReadonlySet<string>, roots: string[]): boolean {
  return set.size > 0 && roots.some((root) => set.has(pathIdentity(root)));
}

export function useGitStage(stage: Stage, roots: string[]): boolean {
  return useStages((state) => includesAny(state[stage], roots));
}

export function isGitStage(stage: Stage, roots: string[]): boolean {
  return includesAny(useStages.getState()[stage], roots);
}

export function assertGitIdle(roots: string[]) {
  if (isGitStage("committing", roots))
    throw new Error("后台正在提交，请等它完成");
  if (isGitStage("pushing", roots)) throw new Error("后台正在推送，请等它完成");
}

function hold(stage: Stage, targets: GitTarget[]): () => void {
  const keys = targets.map((target) => pathIdentity(target.repoRoot));
  useStages.setState((state) => ({
    [stage]: new Set([...state[stage], ...keys]),
  }));
  return () =>
    useStages.setState((state) => ({
      [stage]: new Set([...state[stage]].filter((key) => !keys.includes(key))),
    }));
}

const rootsOf = (targets: GitTarget[]) => targets.map((t) => t.repoRoot);

function label(targets: GitTarget[]): string {
  return targets.length === 1 ? targets[0].name : `${targets.length} 个仓库`;
}

/** "name: error" per line, or just the error when there is only one repo. */
function describeFailures(
  targets: GitTarget[],
  failures: { name: string; error: string }[],
): string {
  return failures
    .map(({ name, error }) =>
      targets.length === 1 ? error : `${name}：${error}`,
    )
    .join("\n");
}

async function pushOne(
  repoRoot: string,
  status: GitStatusSnapshot,
  signal: AbortSignal,
): Promise<void> {
  if (status.behind > 0)
    throw new Error("本地与远程已分叉，请先拉取并合并再推送");
  try {
    await cancellable(signal, repoRoot, "push", () => native.gitPush(repoRoot));
  } catch (error) {
    const message = errorMessage(error);
    if (!/non-fast-forward|fetch first/i.test(message)) throw error;
    // Learn what the remote holds, so the panel offers the merge instead of
    // the same push again.
    await cancellable(signal, repoRoot, "fetch", () =>
      native.gitFetch(repoRoot),
    ).catch(() => {});
    throw new Error(`远程有新的提交，请先拉取并合并再推送\n${message}`);
  }
}

/** One repo at a time, so credential prompts never overlap. */
async function pushTargets(
  targets: GitTarget[],
  branches: ReadonlyMap<string, string> | null,
  report: Report,
  signal: AbortSignal,
): Promise<string> {
  const failures: { name: string; error: string }[] = [];
  const pushed: string[] = [];
  let upstream = "";
  for (const [index, { repoRoot, name }] of targets.entries()) {
    if (signal.aborted) break;
    report(
      targets.length === 1
        ? "正在推送"
        : `正在推送 ${name}（${index + 1}/${targets.length}）`,
    );
    try {
      const status = await native.gitStatus(repoRoot);
      const expected = branches?.get(repoRoot);
      if (expected && status.branch !== expected)
        throw new Error(`分支已从 ${expected} 切换到 ${status.branch}，未推送`);
      if (!status.upstream) {
        if (branches || targets.length === 1)
          throw new Error("分支还没有远程，请先发布分支");
        continue;
      }
      if (status.ahead === 0) continue;
      await pushOne(repoRoot, status, signal);
      pushed.push(name);
      upstream = status.upstream;
    } catch (error) {
      failures.push({ name, error: errorMessage(error) });
    }
  }
  if (signal.aborted) {
    if (pushed.length === 0) throw new Error("已取消推送");
    if (pushed.length < targets.length)
      return `已推送 ${pushed.join("、")}，其余已取消`;
  }
  if (failures.length > 0) {
    const done = pushed.length ? `已推送 ${pushed.join("、")}\n` : "";
    throw new Error(done + describeFailures(targets, failures));
  }
  if (pushed.length === 0) return "没有可推送的提交";
  return targets.length === 1
    ? `已推送到 ${upstream}`
    : `已推送 ${pushed.join("、")}`;
}

async function runPush(
  title: string,
  targets: GitTarget[],
  work: (report: Report, signal: AbortSignal) => Promise<string>,
): Promise<string | null> {
  assertGitIdle(rootsOf(targets));
  const release = hold("pushing", targets);
  try {
    return await runTask(`${title} ${label(targets)}`, work);
  } finally {
    release();
    emitEvent("git:changed", rootsOf(targets));
  }
}

export function pushInBackground(targets: GitTarget[]) {
  return runPush("推送", targets, (report, signal) =>
    pushTargets(targets, null, report, signal),
  );
}

export function publishInBackground(target: GitTarget, remote: string) {
  return runPush("发布分支", [target], async (_report, signal) => {
    await cancellable(signal, target.repoRoot, "push", () =>
      native.gitPushAdvanced(target.repoRoot, { remote }),
    );
    return `已发布到 ${remote}`;
  });
}

async function preCommitWarnings(targets: GitTarget[]): Promise<string[]> {
  const checks = await Promise.all(
    targets.map((target) => native.gitPreCommitChecks(target.repoRoot)),
  ).catch((error) => {
    throw new Error(`提交前检查没有完成：${errorMessage(error)}`);
  });
  return [
    ...new Set(
      checks.flatMap((check, index) =>
        check.warnings.map((warning) =>
          targets.length === 1 ? warning : `${targets[index].name}：${warning}`,
        ),
      ),
    ),
  ];
}

/**
 * Native pull preserves the local index and stops on restore conflicts, so
 * nothing is committed until every repository has completed that round trip.
 * Returns the branch each repo was on.
 */
async function pullBeforeCommit(
  targets: GitTarget[],
  signal: AbortSignal,
): Promise<Map<string, string>> {
  const branches = new Map<string, string>();
  const failures: { name: string; error: string }[] = [];
  for (const { repoRoot, name } of targets) {
    try {
      const before = await native.gitStatus(repoRoot);
      branches.set(repoRoot, before.branch);
      if (!before.upstream) continue;
      await cancellable(signal, repoRoot, "fetch", () =>
        native.gitFetch(repoRoot),
      );
      const fresh = await native.gitStatus(repoRoot);
      if (fresh.behind === 0) continue;
      if (fresh.ahead > 0)
        throw new Error(
          `本地领先 ${fresh.ahead}、落后 ${fresh.behind}，已分叉，请先手动合并或变基`,
        );
      await cancellable(signal, repoRoot, "fetch", () =>
        native.gitPullFfOnly(repoRoot),
      );
      invalidateRepoDiffs(repoRoot);
    } catch (error) {
      assertNotCancelled(signal);
      failures.push({ name, error: errorMessage(error) });
    }
  }
  if (failures.length > 0)
    throw new Error(`拉取失败，未提交。${describeFailures(targets, failures)}`);
  return branches;
}

export async function commitInBackground({
  targets,
  message,
  push,
  skipChecks,
  onWarnings,
  onCommitted,
}: {
  targets: GitTarget[];
  message: string;
  push: boolean;
  skipChecks: boolean;
  /** Ask the user about the warnings; false when nobody is there to ask. */
  onWarnings: (warnings: string[]) => boolean;
  /** Settles before the repos are released for staging and new commits. */
  onCommitted: (summary: string, lastSha: string) => Promise<void>;
}): Promise<string | null> {
  const roots = rootsOf(targets);
  if (push) assertGitIdle(roots);
  else if (isGitStage("committing", roots))
    throw new Error("后台正在提交，请等它完成");
  const releaseCommit = hold("committing", targets);
  const releasePush = push ? hold("pushing", targets) : () => {};
  try {
    return await runTask(
      `${push ? "提交并推送" : "提交"} ${label(targets)}`,
      async (report, signal) => {
        if (!skipChecks) {
          report("正在检查");
          const warnings = await preCommitWarnings(targets);
          assertNotCancelled(signal);
          if (warnings.length > 0) {
            if (onWarnings(warnings)) return null;
            throw new Error(
              `提交前检查发现问题，未提交。请回到该项目重新提交并确认：\n${warnings.join("\n")}`,
            );
          }
        }
        if (push) report("正在拉取远程提交");
        const branches = push ? await pullBeforeCommit(targets, signal) : null;

        const failures: { name: string; error: string }[] = [];
        const done: string[] = [];
        let lastSha = "";
        // Sequential: a shared message still means N independent commits, and
        // stopping mid-way has to leave a legible record of how far it got.
        for (const { repoRoot, name } of targets) {
          if (signal.aborted) break;
          report(targets.length === 1 ? "正在提交" : `正在提交 ${name}`);
          try {
            const commit = await cancellable(signal, repoRoot, "commit", () =>
              native.gitCommit(repoRoot, message),
            );
            lastSha = commit.commitSha;
            invalidateRepoDiffs(repoRoot);
            done.push(`${name} ${lastSha.slice(0, 7)}`);
          } catch (error) {
            failures.push({ name, error: errorMessage(error) });
          }
        }
        const summary = `已提交 ${done.join("、")}`;
        if (signal.aborted && done.length < targets.length) {
          if (done.length === 0) throw new Error("已取消提交");
          return `${summary}，其余已取消`;
        }
        if (failures.length > 0)
          throw new Error(
            (done.length ? `${summary}\n` : "") +
              describeFailures(targets, failures),
          );
        await onCommitted(summary, lastSha);
        releaseCommit();
        if (!push) return summary;
        emitEvent("git:changed", roots);
        try {
          return `${summary}，${await pushTargets(targets, branches, report, signal)}`;
        } catch (error) {
          if (signal.aborted) return `${summary}，已取消推送`;
          throw new Error(`${summary}，但没有推送。${errorMessage(error)}`);
        }
      },
    );
  } finally {
    releaseCommit();
    releasePush();
    emitEvent("git:changed", roots);
  }
}
