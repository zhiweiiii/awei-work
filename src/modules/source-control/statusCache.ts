import type { GitRepoInfo, GitStatusSnapshot } from "@/lib/native";

const LIMIT = 64;

type Entry = { repo: GitRepoInfo; status: GitStatusSnapshot };

// Last known snapshots, shown while a revisited project re-reads its status.
const entries = new Map<string, Entry>();

export function recallStatus(key: string | null): Entry | null {
  return key ? (entries.get(key) ?? null) : null;
}

export function rememberStatus(key: string, entry: Entry | null): void {
  entries.delete(key);
  if (!entry) return;
  entries.set(key, entry);
  if (entries.size > LIMIT) {
    const oldest = entries.keys().next().value;
    if (oldest !== undefined) entries.delete(oldest);
  }
}

export function repoFromStatus(status: GitStatusSnapshot): GitRepoInfo {
  return {
    repoRoot: status.repoRoot,
    branch: status.branch,
    upstream: status.upstream,
    isDetached: status.isDetached,
  };
}
