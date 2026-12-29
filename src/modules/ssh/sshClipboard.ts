import { invoke } from "@tauri-apps/api/core";
import { joinPath, type Side } from "@/modules/ssh/api";
import {
  groupByDirectory,
  type TransferSource,
} from "@/modules/ssh/SshFileDrag";

export type CopiedFiles =
  | { side: "local"; paths: string[]; sources: TransferSource[] }
  | { side: "remote"; connection: number; sources: TransferSource[] };

// Local files go through the Windows clipboard, so Explorer sees them. Remote
// files have no such format: their paths are copied as text, and that text is
// what tells a later paste whether something else has been copied since.
let remote: {
  connection: number;
  source: TransferSource;
  text: string;
} | null = null;

export async function copyFiles(
  side: Side,
  connection: number,
  source: TransferSource,
): Promise<void> {
  const paths = source.names.map((name) => joinPath(source.directory, name));
  if (side === "local") {
    await invoke("fs_clipboard_write_files", { paths });
    return;
  }
  const text = paths.join("\n");
  await navigator.clipboard.writeText(text);
  remote = { connection, source, text };
}

export async function copiedFiles(): Promise<CopiedFiles | null> {
  const paths = await invoke<string[]>("fs_clipboard_file_paths");
  if (paths.length)
    return { side: "local", paths, sources: groupByDirectory(paths) };
  if (!remote) return null;
  const text = await navigator.clipboard.readText();
  if (text.replace(/\r\n/g, "\n") !== remote.text) return null;
  return {
    side: "remote",
    connection: remote.connection,
    sources: [remote.source],
  };
}
