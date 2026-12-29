import { normalizePath } from "@/lib/pathIdentity";
import type { GitChangedFile, GitStatusSnapshot } from "@/lib/native";

export type GitStatusCode = "M" | "A" | "D" | "U" | "R";

function normalizeStatusCode(status: string): GitStatusCode {
  switch (status.trim().toUpperCase()) {
    case "?":
    case "U":
      return "U";
    case "A":
      return "A";
    case "D":
      return "D";
    case "R":
    case "C":
      return "R";
    default:
      return "M";
  }
}

function statusCodeForFile(file: GitChangedFile): GitStatusCode {
  if (file.untracked) return "U";
  if (file.indexStatus === "U" || file.worktreeStatus === "U") return "U";
  const primary = file.unstaged ? file.worktreeStatus : file.indexStatus;
  const fallback = file.unstaged ? file.indexStatus : file.worktreeStatus;
  return normalizeStatusCode(primary !== " " ? primary : fallback);
}

export function buildGitStatusMap(
  status: GitStatusSnapshot,
): Map<string, GitStatusCode> {
  const map = new Map<string, GitStatusCode>();
  for (const file of status.changedFiles) {
    map.set(normalizePath(file.path), statusCodeForFile(file));
  }
  return map;
}

const DIR_PRIORITY: Record<GitStatusCode, number> = {
  M: 5,
  U: 4,
  A: 3,
  R: 2,
  D: 1,
};

// Propagate each changed file's status up to its ancestor directories so a
// collapsed folder still signals where changes live. One pass over the map,
// O(files x depth); call once per snapshot.
export function bubbleUpDirectoryStatuses(
  map: Map<string, GitStatusCode>,
): void {
  for (const [path, code] of [...map.entries()]) {
    const segs = path.split("/");
    segs.pop();
    let prefix = "";
    for (const seg of segs) {
      prefix = prefix ? `${prefix}/${seg}` : seg;
      const existing = map.get(prefix);
      if (!existing || DIR_PRIORITY[code] > DIR_PRIORITY[existing]) {
        map.set(prefix, code);
      }
    }
  }
}

function uniqueRoots(roots: Array<string | null | undefined>): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const root of roots) {
    if (!root) continue;
    const norm = normalizePath(root);
    if (seen.has(norm)) continue;
    seen.add(norm);
    out.push(norm);
  }
  return out;
}

function repoRelativePath(
  absolutePath: string,
  roots: string[],
): string | null {
  const abs = normalizePath(absolutePath);
  for (const repo of uniqueRoots(roots)) {
    if (abs === repo) return "";
    if (abs.startsWith(`${repo}/`)) return abs.slice(repo.length + 1);
  }
  return null;
}

export function lookupGitStatus(
  map: Map<string, GitStatusCode>,
  repoRoot: string,
  absolutePath: string,
  alternateRoots: string[] = [],
): GitStatusCode | null {
  const rel = repoRelativePath(absolutePath, [repoRoot, ...alternateRoots]);
  if (rel === null) return null;
  return map.get(rel) ?? null;
}

/**
 * Pick the repo whose root contains `absolutePath`, deepest one wins. Returns
 * null when no repo covers the path. Repos and the path are expected to be
 * already normalized (forward slashes, no trailing slash).
 */
export function containingRepoRoot(
  repos: string[],
  absolutePath: string,
): string | null {
  if (repos.length === 0) return null;
  const abs = normalizePath(absolutePath);
  let best: string | null = null;
  for (const root of uniqueRoots(repos)) {
    if (abs !== root && !abs.startsWith(`${root}/`)) continue;
    if (best === null || root.length > best.length) best = root;
  }
  return best;
}
