import { formatBytes } from "@/lib/formatBytes";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { errorToast } from "@/lib/errorToast";
import { flashSurface } from "@/lib/flashSurface";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  joinPath,
  listDirectory,
  parentDirectory,
  type Side,
  type SshEntry,
  type SshListing,
  type TransferProgress,
} from "@/modules/ssh/api";
import {
  type FileDrop,
  SshFileDrag,
  type TransferSource,
} from "@/modules/ssh/SshFileDrag";
import { copiedFiles, copyFiles } from "@/modules/ssh/sshClipboard";
import {
  rememberSshDirectory,
  sshFileDirectories,
  type SshProfile,
} from "@/modules/ssh/store";

type BrowserState = {
  listing: SshListing | null;
  selected: Set<string>;
  loading: boolean;
  error: string;
};
const initial = (): BrowserState => ({
  listing: null,
  selected: new Set(),
  loading: true,
  error: "",
});

type FileEdit = { directory: string; oldName?: string; name: string };
type TransferKind = "upload" | "download" | "copy";
type TransferPlan = {
  kind: TransferKind;
  /** Connection the files are read from; differs from this one after copying on another server. */
  connection: number;
  sources: TransferSource[];
  destination: string;
  /** Entry of the open destination listing that receives the files. */
  folder: string | null;
  overwrite: boolean;
  conflicts: string[];
};
const KIND_LABEL: Record<TransferKind, string> = {
  upload: "上传",
  download: "下载",
  copy: "复制",
};
const destinationSide = (kind: TransferKind): Side =>
  kind === "download" ? "local" : "remote";
type Received = { side: Side; directory: string; names: ReadonlySet<string> };

const FILE_ROW =
  "grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-2 px-2 py-1 @min-[20rem]:grid-cols-[1rem_minmax(0,1fr)_3.5rem_7rem]";
const MODIFIED_CELL =
  "col-span-2 col-start-2 whitespace-nowrap text-[11px] tabular-nums text-muted-foreground @min-[20rem]:col-span-1 @min-[20rem]:col-start-4 @min-[20rem]:text-right";
const modifiedFormat = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const ModifiedTime = memo(function ModifiedTime({
  seconds,
}: {
  seconds: number;
}) {
  const date = new Date(seconds * 1000);
  if (seconds === 0 || !Number.isFinite(date.getTime()))
    return <span className={MODIFIED_CELL}>未知</span>;
  return (
    <time
      className={MODIFIED_CELL}
      dateTime={date.toISOString()}
      title={date.toLocaleString("zh-CN", { hourCycle: "h23" })}
    >
      {modifiedFormat.format(date)}
    </time>
  );
});

export function SshFiles({
  id,
  profile,
  projectDirectory,
  active,
}: {
  id: number;
  profile: SshProfile;
  active: boolean;
  projectDirectory: string | null;
}) {
  const [localDefault] = useState(() => projectDirectory || undefined);
  const [local, setLocal] = useState<BrowserState>(initial);
  const [remote, setRemote] = useState<BrowserState>(initial);
  const [progress, setProgress] = useState<TransferProgress | null>(null);
  const [busy, setBusy] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [message, setMessage] = useState("");
  const [overwrite, setOverwrite] = useState(false);
  const [pending, setPending] = useState<TransferPlan | null>(null);
  const [received, setReceived] = useState<Received | null>(null);
  const [focused, setFocused] = useState<Side>("remote");
  const live = useRef(false);
  const gate = useRef(false);
  const task = useRef<{ id: string; connection: number } | null>(null);
  const cancelled = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const generations = useRef({ local: 0, remote: 0 });
  const setters = { local: setLocal, remote: setRemote };
  const load = useCallback(
    async (side: Side, ...directories: (string | undefined)[]) => {
      const generation = ++generations.current[side];
      const set = side === "local" ? setLocal : setRemote;
      set((before) => ({ ...before, loading: true, error: "" }));
      const current = () =>
        live.current && generations.current[side] === generation;
      let message = "";
      for (const directory of new Set(directories)) {
        try {
          const listing = await listDirectory(id, side, directory);
          if (!current()) return;
          set((before) => ({
            ...before,
            listing,
            loading: false,
            selected: new Set(),
          }));
          void rememberSshDirectory(profile, side, listing.path).catch(
            (error: unknown) => {
              if (current()) errorToast("保存 SSH 目录失败", error);
            },
          );
          return listing;
        } catch (error) {
          if (!current()) return;
          message = String(error);
        }
      }
      if (current())
        set((before) => ({ ...before, loading: false, error: message }));
    },
    [id, profile],
  );
  useEffect(() => {
    live.current = true;
    let cancelled = false;
    void sshFileDirectories(profile)
      .catch((error: unknown): Partial<Record<Side, string>> => {
        if (!cancelled) errorToast("读取 SSH 目录记录失败", error);
        return {};
      })
      .then((saved) => {
        if (cancelled) return;
        void load(
          "local",
          saved.local ?? localDefault,
          localDefault,
          undefined,
        );
        void load("remote", saved.remote, undefined);
      });
    return () => {
      cancelled = true;
      live.current = false;
      generations.current.local++;
      generations.current.remote++;
    };
  }, [load, localDefault, profile]);
  const edit = async (side: Side, edit: FileEdit) => {
    if (gate.current) throw new Error("请等待当前文件操作完成");
    gate.current = true;
    setMutating(true);
    try {
      const { directory, name, oldName } = edit;
      if (oldName === undefined) {
        await invoke("ssh_mkdir", { id, side, directory, folderName: name });
      } else {
        await invoke("ssh_rename", {
          id,
          side,
          directory,
          oldName,
          newName: name,
        });
      }
      if (live.current) await load(side, directory);
    } finally {
      gate.current = false;
      if (live.current) setMutating(false);
    }
  };
  const blocked = busy || mutating || local.loading || remote.loading;
  const planSelected = (from: Side): TransferPlan | null => {
    const source = from === "local" ? local : remote;
    const target = from === "local" ? remote : local;
    if (!source.listing || !target.listing || !source.selected.size)
      return null;
    return {
      kind: from === "local" ? "upload" : "download",
      connection: id,
      sources: [
        { directory: source.listing.path, names: [...source.selected] },
      ],
      destination: target.listing.path,
      folder: null,
      overwrite,
      conflicts: [],
    };
  };
  const transferSelected = (from: Side) => {
    const plan = planSelected(from);
    if (!plan) return;
    if (overwrite) setPending(plan);
    else void transfer(plan);
  };
  const failed = (error: unknown) => {
    if (live.current)
      setMessage(error instanceof Error ? error.message : String(error));
  };
  const exclusive = async <T,>(operation: () => Promise<T>) => {
    if (gate.current || blocked) return;
    gate.current = true;
    setMutating(true);
    setProgress(null);
    setMessage("");
    try {
      return await operation();
    } catch (error) {
      failed(error);
    } finally {
      gate.current = false;
      if (live.current) setMutating(false);
    }
  };
  const conflictsIn = async (
    side: Side,
    directory: string,
    sources: TransferSource[],
  ) => {
    const { entries } = await listDirectory(id, side, directory);
    const key = (name: string) =>
      side === "local" ? name.toLowerCase() : name;
    const existing = new Set(entries.map((entry) => key(entry.name)));
    return sources
      .flatMap((source) => source.names)
      .filter((name) => existing.has(key(name)));
  };
  const preparePlan = async (
    kind: TransferKind,
    connection: number,
    sources: TransferSource[],
    folder: string | null,
  ): Promise<TransferPlan | null> => {
    const side = destinationSide(kind);
    const listing = (side === "local" ? local : remote).listing;
    if (!listing) return null;
    const destination = folder ? joinPath(listing.path, folder) : listing.path;
    // Pasting where the files already are makes renamed duplicates.
    const duplicate =
      kind === "copy" &&
      sources.every((source) => source.directory === destination);
    const conflicts = duplicate
      ? []
      : await conflictsIn(side, destination, sources);
    return {
      kind,
      connection,
      sources,
      destination,
      folder,
      conflicts,
      overwrite: conflicts.length > 0,
    };
  };
  const begin = (plan: TransferPlan | null | undefined) => {
    if (!plan || !live.current) return;
    if (plan.conflicts.length) setPending(plan);
    else void transfer(plan);
  };
  const drop = async ({ from, sources, folder }: FileDrop) =>
    begin(
      await exclusive(() =>
        preparePlan(
          from === "local" ? "upload" : "download",
          id,
          sources,
          folder,
        ),
      ),
    );
  const copy = (side: Side) =>
    exclusive(async () => {
      const { listing, selected } = side === "local" ? local : remote;
      if (!listing || !selected.size) return;
      await copyFiles(side, id, {
        directory: listing.path,
        names: [...selected],
      });
      if (live.current)
        setMessage(
          `已复制 ${selected.size} 项，${side === "local" ? "可粘贴到远程栏或资源管理器" : "可粘贴到本地栏或远程的其他目录"}`,
        );
    });
  const pasteLocally = async (paths: string[], sources: TransferSource[]) => {
    const directory = local.listing?.path;
    if (!directory) return;
    const conflicts = await conflictsIn("local", directory, sources);
    if (conflicts.length)
      throw new Error(
        `当前目录已有 ${conflicts.slice(0, 3).join("、")}${conflicts.length > 3 ? ` 等 ${conflicts.length} 项` : ""}，未粘贴`,
      );
    try {
      await invoke("fs_copy", { sources: paths, destDir: directory });
    } finally {
      if (live.current) await load("local", directory);
    }
    if (live.current) setMessage(`已粘贴 ${paths.length} 项`);
  };
  const paste = async (side: Side) =>
    begin(
      await exclusive(async () => {
        const copied = await copiedFiles();
        if (!copied) throw new Error("剪贴板里没有可粘贴的文件");
        if (copied.side === "local") {
          if (side === "local") {
            await pasteLocally(copied.paths, copied.sources);
            return null;
          }
          return preparePlan("upload", id, copied.sources, null);
        }
        if (side === "local")
          return preparePlan(
            "download",
            copied.connection,
            copied.sources,
            null,
          );
        if (copied.connection !== id)
          throw new Error("不同连接之间不能直接粘贴，请先粘贴到本地栏再上传");
        return preparePlan("copy", id, copied.sources, null);
      }),
    );
  const transfer = async (plan: TransferPlan) => {
    if (gate.current || blocked || !local.listing || !remote.listing) return;
    const localDirectory = local.listing.path;
    const remoteDirectory = remote.listing.path;
    const { kind, connection, sources, destination, folder } = plan;
    gate.current = true;
    cancelled.current = false;
    setBusy(true);
    setCancelling(false);
    setPending(null);
    setMessage("");
    setReceived(null);
    const taskId = crypto.randomUUID();
    task.current = { id: taskId, connection };
    setProgress({ taskId, file: "准备传输…", bytes: 0, files: 0 });
    let bytes = 0;
    let files = 0;
    let completed = false;
    try {
      for (const source of sources) {
        if (cancelled.current) throw new Error("传输已取消");
        const base = { bytes, files };
        const total = (value: TransferProgress) => ({
          ...value,
          bytes: base.bytes + value.bytes,
          files: base.files + value.files,
        });
        const onProgress = new Channel<TransferProgress>();
        onProgress.onmessage = (value) => {
          if (live.current && task.current?.id === value.taskId)
            setProgress(total(value));
        };
        const result = total(
          await (kind === "copy"
            ? invoke<TransferProgress>("ssh_remote_copy", {
                id: connection,
                request: {
                  taskId,
                  names: source.names,
                  sourceDirectory: source.directory,
                  directory: destination,
                  overwrite: plan.overwrite,
                },
                onProgress,
              })
            : invoke<TransferProgress>("ssh_transfer", {
                id: connection,
                request: {
                  taskId,
                  direction: kind,
                  names: source.names,
                  localDirectory:
                    kind === "upload" ? source.directory : destination,
                  remoteDirectory:
                    kind === "upload" ? destination : source.directory,
                  overwrite: plan.overwrite,
                },
                onProgress,
              })),
        );
        ({ bytes, files } = result);
        if (live.current) setProgress(result);
      }
      completed = true;
      if (live.current)
        setMessage(`已完成 ${files} 个文件，${formatBytes(bytes)}`);
    } catch (error) {
      failed(error);
    }
    gate.current = false;
    task.current = null;
    if (!live.current) return;
    setBusy(false);
    setCancelling(false);
    const [nextLocal, nextRemote] = await Promise.all([
      load("local", localDirectory),
      load("remote", remoteDirectory),
    ]);
    const listing = destinationSide(kind) === "local" ? nextLocal : nextRemote;
    if (completed && listing && live.current && task.current === null)
      setReceived({
        side: destinationSide(kind),
        directory: listing.path,
        names: new Set(
          folder ? [folder] : sources.flatMap((source) => source.names),
        ),
      });
  };
  const cancel = () => {
    if (!task.current || cancelling) return;
    cancelled.current = true;
    setCancelling(true);
    void invoke("ssh_transfer_cancel", {
      id: task.current.connection,
      taskId: task.current.id,
    }).catch((error: unknown) => {
      if (live.current) {
        setMessage(String(error));
        setCancelling(false);
      }
    });
  };
  const shortcuts = useRef({ copy, paste, focused, enabled: false });
  shortcuts.current = {
    copy,
    paste,
    focused,
    enabled: active && pending === null,
  };
  useEffect(() => {
    // On the window because opening a folder removes the focused row, and a
    // paste right after that still belongs to the pane that was clicked last.
    const onKeyDown = (event: KeyboardEvent) => {
      const { copy, paste, focused, enabled } = shortcuts.current;
      const target = event.target as HTMLElement;
      if (
        !enabled ||
        event.defaultPrevented ||
        event.repeat ||
        !event.ctrlKey ||
        event.shiftKey ||
        event.altKey ||
        (target !== document.body && !rootRef.current?.contains(target)) ||
        target.closest("input:not([type=checkbox])")
      )
        return;
      const key = event.key.toLowerCase();
      if (key === "c" && window.getSelection()?.isCollapsed !== false)
        void copy(focused);
      else if (key === "v") void paste(focused);
      else return;
      event.preventDefault();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
  return (
    <div ref={rootRef} className="flex h-full min-h-0 flex-col text-xs">
      <SshFileDrag
        rootRef={rootRef}
        blocked={blocked || pending !== null}
        directories={{
          local: local.listing?.path ?? null,
          remote: remote.listing?.path ?? null,
        }}
        selected={{ local: local.selected, remote: remote.selected }}
        onDrop={(request) => void drop(request)}
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <button
          type="button"
          className="ssh-button"
          disabled={blocked || !local.selected.size || !remote.listing}
          onClick={() => transferSelected("local")}
        >
          上传 →
        </button>
        <button
          type="button"
          className="ssh-button"
          disabled={blocked || !remote.selected.size || !local.listing}
          onClick={() => transferSelected("remote")}
        >
          ← 下载
        </button>
        <span className="min-w-0 truncate text-[11px] text-muted-foreground">
          拖动或 Ctrl+C / Ctrl+V 传文件，也可从资源管理器拖入或粘贴
        </span>
        <label className="ml-auto flex shrink-0 items-center gap-1.5 text-muted-foreground">
          <input
            type="checkbox"
            checked={overwrite}
            disabled={busy || mutating}
            onChange={(event) => setOverwrite(event.target.checked)}
          />
          覆盖同名文件
        </label>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-[minmax(240px,1fr)_minmax(240px,1fr)] divide-x divide-border overflow-x-auto">
        {(["local", "remote"] as const).map((side) => (
          <FileList
            key={side}
            side={side}
            state={side === "local" ? local : remote}
            busy={busy || mutating}
            focused={focused === side}
            onFocus={() => setFocused(side)}
            onCopy={() => void copy(side)}
            onPaste={() => void paste(side)}
            received={received?.side === side ? received : null}
            onEdit={(request) => edit(side, request)}
            onNavigate={(path) => void load(side, path)}
            onSelect={(name) =>
              setters[side]((before) => {
                const selected = new Set(before.selected);
                if (selected.has(name)) selected.delete(name);
                else selected.add(name);
                return { ...before, selected };
              })
            }
          />
        ))}
      </div>
      {(progress || message) && (
        <div
          className="flex items-center gap-3 border-t border-border px-3 py-2 animate-in fade-in slide-in-from-bottom-1 duration-150"
          aria-live="polite"
        >
          <div className="min-w-0 flex-1">
            <p
              key={busy ? "ongoing" : "result"}
              className={
                busy || !message.startsWith("已完成")
                  ? "truncate"
                  : "truncate text-emerald-700 animate-in fade-in duration-200 dark:text-emerald-400"
              }
            >
              {busy
                ? `${cancelling ? "正在取消" : "传输中"}：${progress?.file ?? ""}`
                : message}
            </p>
            {progress && (busy || !message.startsWith("已完成")) && (
              <p className="mt-1 text-muted-foreground">
                {formatBytes(progress.bytes)} · 已完成 {progress.files} 个文件
              </p>
            )}
          </div>
          {busy && (
            <button
              type="button"
              className="ssh-button"
              disabled={cancelling}
              onClick={cancel}
            >
              取消
            </button>
          )}
        </div>
      )}
      <Dialog
        open={pending !== null}
        onOpenChange={(open) => {
          if (!open) setPending(null);
        }}
      >
        <DialogContent className="gap-4">
          <DialogTitle>覆盖同名文件？</DialogTitle>
          <DialogDescription className="break-words">
            {pending?.conflicts.length
              ? `目标目录已有 ${pending.conflicts.slice(0, 3).join("、")}${pending.conflicts.length > 3 ? ` 等 ${pending.conflicts.length} 项` : ""}。`
              : ""}
            本次{pending ? KIND_LABEL[pending.kind] : ""}
            将替换目标目录中的同名文件，文件夹会合并。取消时已完成的文件会保留。
          </DialogDescription>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              className="ssh-button"
              onClick={() => setPending(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="ssh-button bg-primary text-primary-foreground"
              onClick={() => {
                if (pending) void transfer(pending);
              }}
            >
              确认传输
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function FileList({
  side,
  state,
  busy,
  received,
  focused,
  onFocus,
  onCopy,
  onPaste,
  onEdit,
  onNavigate,
  onSelect,
}: {
  side: Side;
  state: BrowserState;
  busy: boolean;
  received: Received | null;
  focused: boolean;
  onFocus: () => void;
  onCopy: () => void;
  onPaste: () => void;
  onEdit: (request: FileEdit) => Promise<void>;
  onNavigate: (path: string) => void;
  onSelect: (name: string) => void;
}) {
  const [address, setAddress] = useState("");
  const [draft, setDraft] = useState<FileEdit | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const gate = useRef(false);
  const mounted = useRef(true);
  const filesRef = useRef<HTMLDivElement>(null);
  const lastReceived = useRef<Received | null>(null);
  useEffect(() => {
    const list = filesRef.current;
    if (
      !list ||
      !received ||
      received === lastReceived.current ||
      state.loading ||
      state.listing?.path !== received.directory
    )
      return;
    lastReceived.current = received;
    const bounds = list.getBoundingClientRect();
    for (const row of list.querySelectorAll<HTMLElement>("[data-ssh-entry]")) {
      if (!received.names.has(row.dataset.sshEntry ?? "")) continue;
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= bounds.top || rect.top >= bounds.bottom) continue;
      flashSurface(row);
    }
  }, [received, state.loading, state.listing?.path]);
  useEffect(() => {
    setAddress(state.listing?.path ?? "");
    setError("");
  }, [state.listing?.path]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const navigate = (entry: SshEntry) => {
    if (entry.kind === "dir" && state.listing && !blocked)
      onNavigate(joinPath(state.listing.path, entry.name));
  };
  const blocked = busy || state.loading;
  const onlySelected =
    state.selected.size === 1 ? [...state.selected][0] : undefined;
  const startEdit = (oldName?: string) => {
    if (blocked || !state.listing) return;
    setError("");
    setDraft({ directory: state.listing.path, oldName, name: oldName ?? "" });
  };
  const rename = draft?.oldName !== undefined;
  return (
    <section
      data-ssh-side={side}
      onPointerDownCapture={onFocus}
      onFocusCapture={onFocus}
      className="@container flex min-h-0 min-w-[190px] flex-col"
    >
      <div className="flex flex-wrap items-center gap-2 px-2 pt-2">
        <span
          className={`font-medium ${focused ? "text-primary" : ""}`}
          title={focused ? "Ctrl+C / Ctrl+V 作用于这一栏" : undefined}
        >
          {side === "local" ? "本地" : "远程"}
        </span>
        <span className="ml-auto text-muted-foreground">
          {state.selected.size ? `已选 ${state.selected.size}` : ""}
        </span>
        <button
          type="button"
          title="刷新"
          className="ssh-button"
          disabled={blocked}
          onClick={() =>
            onNavigate(state.listing?.path ?? (side === "remote" ? "." : ""))
          }
        >
          刷新
        </button>
        <button
          type="button"
          className="ssh-button"
          disabled={blocked || !state.listing}
          onClick={() => startEdit()}
        >
          新建目录
        </button>
        <button
          type="button"
          className="ssh-button"
          title="复制选中项（Ctrl+C）"
          disabled={blocked || !state.selected.size}
          onClick={onCopy}
        >
          复制
        </button>
        <button
          type="button"
          className="ssh-button"
          title="粘贴到当前目录（Ctrl+V）"
          disabled={blocked || !state.listing}
          onClick={onPaste}
        >
          粘贴
        </button>
        <button
          type="button"
          className="ssh-button"
          disabled={blocked || onlySelected === undefined}
          onClick={() => {
            if (onlySelected !== undefined) startEdit(onlySelected);
          }}
        >
          重命名
        </button>
      </div>
      <form
        className="flex gap-1 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!blocked && address.trim()) onNavigate(address.trim());
        }}
      >
        <button
          type="button"
          className="ssh-button"
          title="上级目录"
          disabled={blocked || !state.listing}
          onClick={() => {
            if (state.listing)
              onNavigate(parentDirectory(state.listing.path, side));
          }}
        >
          ↑
        </button>
        <input
          className="ssh-input min-w-0 flex-1"
          aria-label={`${side === "local" ? "本地" : "远程"}路径`}
          value={address}
          disabled={blocked}
          onChange={(event) => setAddress(event.target.value)}
          placeholder={side === "local" ? "C:/Users/用户名" : "/home"}
        />
        <button type="submit" className="ssh-button" disabled={blocked}>
          前往
        </button>
      </form>
      {state.error && (
        <p role="alert" className="break-words px-2 pb-2 text-destructive">
          {state.error}
        </p>
      )}
      <div
        ref={filesRef}
        className="min-h-0 flex-1 overflow-auto"
        aria-busy={state.loading}
      >
        {state.loading && (
          <p className="px-3 py-2 text-muted-foreground">读取中…</p>
        )}
        {!state.loading && !state.listing?.entries.length && !state.error && (
          <p className="px-3 py-2 text-muted-foreground">空目录</p>
        )}
        {!state.loading && !!state.listing?.entries.length && (
          <div
            className={`${FILE_ROW} hidden border-b border-border text-[11px] text-muted-foreground @min-[20rem]:grid`}
          >
            <span className="col-start-2">名称</span>
            <span className="text-right">大小</span>
            <span className="text-right">修改时间</span>
          </div>
        )}
        {!state.loading &&
          state.listing?.entries.map((entry) => (
            <div
              key={entry.name}
              data-ssh-entry={entry.name}
              data-ssh-draggable={
                entry.kind === "file" || entry.kind === "dir" ? "" : undefined
              }
              data-ssh-folder={entry.kind === "dir" ? "" : undefined}
              className={`${FILE_ROW} grid hover:bg-accent ${state.selected.has(entry.name) ? "bg-accent" : ""}`}
            >
              <input
                aria-label={`选择 ${entry.name}`}
                type="checkbox"
                checked={state.selected.has(entry.name)}
                disabled={
                  blocked || (entry.kind !== "file" && entry.kind !== "dir")
                }
                onChange={() => onSelect(entry.name)}
              />
              <button
                type="button"
                className="min-w-0 truncate text-left"
                title={entry.name}
                onDoubleClick={() => navigate(entry)}
                onClick={() => {
                  if (
                    !blocked &&
                    (entry.kind === "file" || entry.kind === "dir")
                  )
                    onSelect(entry.name);
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && entry.kind === "dir") {
                    event.preventDefault();
                    navigate(entry);
                  }
                  if (
                    event.key === "F2" &&
                    (entry.kind === "file" || entry.kind === "dir")
                  ) {
                    event.preventDefault();
                    startEdit(entry.name);
                  }
                }}
                disabled={blocked}
              >
                {entry.kind === "dir" ? `${entry.name}/` : entry.name}
              </button>
              <span className="whitespace-nowrap text-right text-[10px] text-muted-foreground">
                {entry.kind === "file"
                  ? formatBytes(entry.size)
                  : entry.kind === "link"
                    ? "链接"
                    : entry.kind === "special"
                      ? "特殊"
                      : ""}
              </span>
              <ModifiedTime seconds={entry.modified} />
            </div>
          ))}
      </div>
      <Dialog
        open={draft !== null}
        onOpenChange={(open) => {
          if (!open && !gate.current) setDraft(null);
        }}
      >
        <DialogContent className="gap-4">
          <DialogTitle>
            {rename ? "重命名" : "新建"}
            {side === "local" ? "本地" : "远程"}
            {rename ? "文件或目录" : "目录"}
          </DialogTitle>
          <DialogDescription className="break-all">
            {draft?.oldName ?? draft?.directory}
          </DialogDescription>
          <form
            className="grid gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              if (
                gate.current ||
                blocked ||
                !draft ||
                !draft.name.trim() ||
                draft.name === draft.oldName
              )
                return;
              gate.current = true;
              setSubmitting(true);
              setError("");
              void onEdit({
                ...draft,
                name: rename ? draft.name : draft.name.trim(),
              })
                .then(() => {
                  if (mounted.current) setDraft(null);
                })
                .catch((error: unknown) => {
                  if (mounted.current) setError(String(error));
                })
                .finally(() => {
                  gate.current = false;
                  if (mounted.current) setSubmitting(false);
                });
            }}
          >
            <input
              aria-label={rename ? "新名称" : "目录名称"}
              className="ssh-input"
              required
              value={draft?.name ?? ""}
              disabled={submitting}
              onFocus={(event) => event.target.select()}
              onChange={(event) => {
                const name = event.target.value;
                setDraft((before) => before && { ...before, name });
              }}
            />
            {error && (
              <p role="alert" className="break-words text-xs text-destructive">
                {error}
              </p>
            )}
            <button
              type="submit"
              className="ssh-button justify-self-end"
              disabled={
                blocked ||
                submitting ||
                !draft?.name.trim() ||
                draft.name === draft.oldName
              }
            >
              {submitting ? "处理中…" : rename ? "重命名" : "创建"}
            </button>
          </form>
        </DialogContent>
      </Dialog>
    </section>
  );
}
