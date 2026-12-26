import { copyButton } from "@/web/clipboard";
import { Conversation, sameMessage, type Turn } from "@/web/conversation";
import { patchChildren } from "@/web/dom";
import { renderMarkdown } from "@/web/markdown";
import { viewButton } from "@/web/viewer";
import {
  isSchedulesMsg,
  isSessionsMsg,
  isTranscriptMsg,
  type ScheduledJob,
  type ServerMsg,
  type SessionInfo,
  type TranscriptMessage,
  type TranscriptMsg,
  type TranscriptPart,
} from "@/web/protocol";
import { MobileWorkspace } from "@/web/workspace";
import { isWorkspaceData, type WorkspaceAction } from "@/web/workspaceProtocol";
import "@/web/style.css";

// ── WebSocket wire protocol (see src-tauri/src/modules/web/mod.rs) ──────
// client → server:
//   first text: { "attach": <id> } or { "list": true }
//   binary:     '0' + bytes        → write input
//   text:       { "scheduleAdd": { id, command, delaySeconds } } → queue a command
//               { "scheduleCancel": <job id> }
//               '1' + JSON         → resize { "cols": N, "rows": N }
// server → client:
//   binary '0' + bytes             → terminal output (seed frame first)
//   text: { "type": "sessions", "sessions": [...], "spaces": [...] }
//         { "type": "attached", "id": N, "cols": C, "rows": R, "alt": bool,
//                               "seed": bool, "agent": string | null }
//         { "type": "agent", "agent": string | null }
//         { "type": "scheduleAck", "requestId": string, "accepted": bool }
//         { "type": "opening", "id": N }
//         { "type": "resized", "cols": C, "rows": R }
//         { "type": "exit", "id": N, "code": C }
//         { "type": "schedules", "jobs": [...] }
//         { "type": "error", "message": "..." }
//
// One session has ONE grid, and whoever is typing owns it (SizeOwner in the
// Rust pty module). Watching never moves it: `attached` reports the grid the
// stream is actually laid out against, and the parser follows it. The phone
// sends NO cols/rows on attach: it renders no grid, so it has no size to want,
// and imposing one would resize the shared PTY and reflow the desktop's screen
// under a program laid out for it. The PTY stays at the desktop's grid, the
// phone parses at that grid, and `resized` keeps it in step when the desktop's
// own window changes.
//
// What the phone shows first is the DESKTOP TERMINAL'S OWN BUFFER, serialized
// and sent as one seed frame - the desktop is the only thing that knows what a
// command line shows, and a second copy of the output kept server-side drifted
// from it. `seed` says whether that frame is coming; `alt` is the fallback
// buffer mode for when it is not.

/** The agent conversation for the attached session, when one is running.
 *
 *  While this is set it IS the conversation: the screen parse still runs, but
 *  only for the thing the transcript cannot know - what the program is asking
 *  you to pick right now. A plain shell has no transcript and the page falls
 *  back to the screen entirely. */
let transcript: TranscriptMsg | null = null;

/** What this page has sent that the transcript has not recorded yet.
 *
 *  The screen path has its own version of this (`Conversation.pending`), and
 *  it drops a message as soon as the PROGRAM paints it. Under a transcript
 *  that is too early: the agent echoes your message on its screen a beat
 *  before it writes the turn out, so the bubble disappeared and came back.
 *  Held here instead until the transcript actually has it.
 *
 *  Each entry remembers the last user message the transcript already carried
 *  when it was sent, because "the transcript has this" can only be answered
 *  against what arrived AFTER the send. See `transcriptRecorded`. */
type Awaiting = {
  text: string;
  afterId: string | null;
  draftText: string;
  at: number;
};
let awaitingTranscript: Awaiting[] = [];
type ImageAttachment = {
  id: string;
  name: string;
  previewUrl: string;
  path: string | null;
  uploading: boolean;
};
const MAX_ATTACHMENTS = 6;
const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
type Submission = {
  id: string;
  text: string;
  draftText: string;
  attachmentIds: string[];
  leafId: number;
  afterId: string | null;
};
let pendingSubmission: Submission | null = null;
const uncertainSubmissions = new Map<number, Submission>();
const projectDrafts = new Map<number, string>();
const projectAttachments = new Map<number, ImageAttachment[]>();
let composerLeafId: number | null = null;
let submissionTimer: number | null = null;

/** A double tap on Send must not stop the turn it just started. */
const STOP_AFTER_SEND_MS = 1500;
/** Two Escapes in a row open Claude Code's rewind menu. */
const STOP_REPEAT_MS = 2000;
let lastSubmitAt = 0;
let lastStopAt = 0;
let sendButtonTimer: number | undefined;

function canStop(): boolean {
  return (
    !thinkingEl.hidden &&
    attachedId !== null &&
    pendingSubmission === null &&
    conv.choices.length === 0 &&
    inputEl.value.trim() === "" &&
    currentAttachments().length === 0
  );
}

const INPUT_HINT = "输入命令或消息…";

function currentSuggestion(): string | null {
  return attachedId !== null &&
    pendingSubmission === null &&
    conv.choices.length === 0 &&
    inputEl.value === "" &&
    currentAttachments().length === 0 &&
    !isTurnInFlight()
    ? conv.suggestion
    : null;
}

function paintSuggestion(): void {
  const suggestion = currentSuggestion();
  const hint = suggestion ?? INPUT_HINT;
  if (inputEl.placeholder !== hint) inputEl.placeholder = hint;
  inputEl.classList.toggle("suggested", suggestion !== null);
  suggestButton.hidden = suggestion === null;
}

/** With nothing typed while the agent works, the button interrupts it. */
function paintSendButton(): void {
  paintSuggestion();
  window.clearTimeout(sendButtonTimer);
  const now = Date.now();
  const stoppable = canStop();
  const wait = Math.max(0, lastSubmitAt + STOP_AFTER_SEND_MS - now);
  const repeat = Math.max(0, lastStopAt + STOP_REPEAT_MS - now);
  const stop = stoppable && wait === 0;
  sendButton.dataset.action = stop ? "stop" : "send";
  const label = stop ? "停止" : "发送";
  if (sendButton.textContent !== label) {
    sendButton.textContent = label;
    sendButton.setAttribute("aria-label", stop ? "停止当前任务" : "发送消息");
  }
  sendButton.disabled = pendingSubmission !== null || (stop && repeat > 0);
  const next = wait || (stop ? repeat : 0);
  if (stoppable && next > 0)
    sendButtonTimer = window.setTimeout(paintSendButton, next);
}

function pressSend(action: string | undefined): void {
  if (action !== "stop") {
    const empty =
      inputEl.value.trim() === "" && currentAttachments().length === 0;
    if (!empty || Date.now() - lastSubmitAt >= STOP_AFTER_SEND_MS) submit();
    return;
  }
  // The turn ended, or something was typed, between touch and release.
  if (!canStop()) return;
  if (!writePty("\x1b")) return;
  lastStopAt = Date.now();
  paintSendButton();
}

function finishSubmission(accepted: boolean, message?: string): void {
  const pending = pendingSubmission;
  if (!pending) return;
  pendingSubmission = null;
  if (submissionTimer !== null) window.clearTimeout(submissionTimer);
  submissionTimer = null;
  lastSubmitAt = Date.now();
  paintSendButton();
  if (!accepted) {
    uncertainSubmissions.set(pending.leafId, pending);
    toast(serverMessage(message) || "发送未确认，内容已保留，请先检查终端");
    return;
  }
  uncertainSubmissions.delete(pending.leafId);
  if (attachedId === pending.leafId) {
    conv.noteSent(pending.text);
    if (
      transcript &&
      !transcriptRecorded(transcript, {
        text: pending.text,
        afterId: pending.afterId,
        draftText: pending.draftText,
        at: Date.now(),
      })
    ) {
      awaitingTranscript.push({
        text: pending.text,
        afterId: pending.afterId,
        draftText: pending.draftText,
        at: Date.now(),
      });
      scheduleAwaitingExpiry();
    }
    followToBottom();
  }
  if (attachedId === pending.leafId && inputEl.value === pending.draftText) {
    inputEl.value = "";
    autoGrow();
  }
  if (pending.attachmentIds.length > 0) {
    removeAttachments(pending.leafId, pending.attachmentIds);
  }
}

const SERVER_MESSAGES: Record<string, string> = {
  "terminal attachment changed": "终端已切换，内容已保留",
  "terminal exited": "终端已退出，内容已保留",
  "terminal input unavailable": "终端暂时无法输入，内容已保留",
  "paste boundary in input": "消息含有不支持的控制字符",
  "invalid submission": "消息格式无效，内容已保留",
  "no terminal attached": "没有已连接的终端",
  "session already exited": "终端已退出",
  "delay too long": "延时不能超过 48 小时",
  "empty command": "命令为空或过长",
  "invalid JSON": "请求格式无效",
  "invalid workspace action": "桌面端不支持该操作",
  "invalid terminal id": "终端不存在",
};

function serverMessage(message: string | undefined): string | undefined {
  if (message?.startsWith("terminal write failed"))
    return "写入终端失败，请检查桌面端";
  return message && (SERVER_MESSAGES[message] ?? message);
}

/** Commands queued to run later, as the server last reported them. */
let schedules: ScheduledJob[] = [];
let knownSessions: SessionInfo[] = [];
let pendingSchedule: { id: string; text: string; leafId: number } | null = null;
let scheduleTimer: number | null = null;

function finishSchedule(accepted: boolean, message?: string) {
  const pending = pendingSchedule;
  if (!pending) return;
  pendingSchedule = null;
  if (scheduleTimer !== null) window.clearTimeout(scheduleTimer);
  scheduleTimer = null;
  $("#sched-go").removeAttribute("disabled");
  if (!accepted) {
    toast(
      serverMessage(message) ||
        "定时任务结果未确认，内容已保留，请检查任务列表",
    );
    return;
  }
  if (attachedId === pending.leafId && inputEl.value === pending.text) {
    inputEl.value = "";
    autoGrow();
  }
  toast("定时任务已保存");
}

/** The grid the parser falls back to if the server ever omits one. The phone
 *  does not have a grid of its own to want: it renders no terminal, so any
 *  size it imposed would only reflow the DESKTOP's screen and lay the program
 *  out at a width nobody is looking at. It attaches without a preference and
 *  parses at whatever the desktop is at. */
const PARSE_FALLBACK_GRID = { cols: 120, rows: 40 } as const;

const $ = <T extends HTMLElement>(sel: string): T => {
  const el = document.querySelector<T>(sel);
  if (!el) throw new Error(`missing ${sel}`);
  return el;
};

const app = $("#app");

app.innerHTML = `
  <div id="thread" class="thread">
    <div id="empty-hint" class="empty-hint" hidden>
      <div class="empty-title">选择项目</div>
      <div class="empty-sub">点左下角的按钮选择项目</div>
    </div>
    <div id="loading-hint" class="empty-hint loading-hint" hidden>
      <div class="empty-sub">正在读取对话…</div>
    </div>
    <div id="stream" class="stream">
      <div id="turns" class="bubbles"></div>
      <div id="live-blocks" class="bubbles"></div>
      <div id="pending" class="bubbles"></div>
    </div>
  </div>
  <div class="composer">
    <span id="status" class="status" role="status"></span>
    <button id="to-bottom" class="to-bottom" hidden>回到最新 ↓</button>
    <div class="composer-panels">
    <div id="choices" class="choices" hidden></div>
    </div>
    <div id="pinned-keys" class="pinned-keys" hidden></div>
    <div id="attachments" class="attachments" hidden></div>
    <div class="inputrow">
      <button id="btn-menu" class="menu-btn" type="button" aria-haspopup="dialog">
        <span id="menu-name" class="menu-name"></span>
        <span id="menu-note" class="menu-note"></span>
      </button>
      <input id="image-input" type="file" accept="image/*" multiple hidden />
      <div class="input-wrap">
        <textarea id="input" class="input" rows="1"
          aria-label="命令或消息" enterkeyhint="enter" autocapitalize="off" autocorrect="off" autocomplete="off" spellcheck="false"></textarea>
        <button id="btn-suggest" class="suggest-btn" type="button" aria-label="填入建议内容" hidden>填入</button>
      </div>
      <button id="btn-send" class="send-btn" type="button" aria-label="发送消息">发送</button>
    </div>
  </div>
  <div id="sheet-info" class="sheet-info">
    <span id="sheet-link"></span>
    <span id="thinking" class="thinking" hidden></span>
    <span id="progstatus" class="mode-chip" hidden></span>
    <span id="model" class="tools-model"></span>
    <div id="agents" class="agents" hidden></div>
  </div>
  <div id="sheet-actions" class="sheet-actions">
    <div id="sched" class="sched" hidden>
      <div class="sched-form">
        <input id="sched-h" class="sched-num" type="number" min="0" max="48"
          inputmode="numeric" placeholder="0" aria-label="小时" />
        <span class="sched-unit">小时</span>
        <input id="sched-m" class="sched-num" type="number" min="0" max="59"
          inputmode="numeric" placeholder="0" aria-label="分钟" />
        <span class="sched-unit">分钟后执行</span>
        <button id="sched-go" class="sched-go" type="button">安排</button>
      </div>
      <div id="sched-list" class="sched-list"></div>
    </div>
    <div id="sheet-tools" class="sheet-tools">
      <button id="btn-image" class="sheet-action" type="button">上传图片</button>
      <button id="btn-sched" class="sheet-action" type="button" aria-expanded="false">定时发送</button>
    </div>
    <div id="keyrow" class="keyrow">
      <button class="key-btn" data-ctrl="27">Esc</button>
      <button class="key-btn" data-ctrl="9">Tab</button>
      <button class="key-btn" data-seq="shift-tab" aria-label="Shift+Tab">⇧Tab</button>
      <button class="key-btn" data-seq="up" aria-label="上">↑</button>
      <button class="key-btn" data-seq="down" aria-label="下">↓</button>
      <button class="key-btn" data-ctrl="13" aria-label="回车">↵</button>
      <button class="key-btn" data-ctrl="3" aria-label="Ctrl+C">^C</button>
      <button class="key-btn" data-ctrl="4" aria-label="Ctrl+D">^D</button>
    </div>
    <button id="btn-install" class="install-btn" type="button" hidden>安装到桌面，全屏打开</button>
  </div>
  <div id="toast" class="toast" hidden></div>
`;

const threadEl = $("#thread") as HTMLDivElement;
const streamEl = $("#stream") as HTMLDivElement;
const turnsEl = $("#turns") as HTMLDivElement;
const emptyHint = $("#empty-hint") as HTMLDivElement;
const loadingHint = $("#loading-hint") as HTMLDivElement;
const statusEl = $("#status") as HTMLSpanElement;
const toastEl = $("#toast") as HTMLDivElement;
const inputEl = $("#input") as HTMLTextAreaElement;
const suggestButton = $("#btn-suggest") as HTMLButtonElement;
const sendButton = $("#btn-send") as HTMLButtonElement;
const imageButton = $("#btn-image") as HTMLButtonElement;
const imageInputEl = $("#image-input") as HTMLInputElement;
const attachmentsEl = $("#attachments") as HTMLDivElement;
const liveBlocksEl = $("#live-blocks") as HTMLDivElement;
const pendingEl = $("#pending") as HTMLDivElement;
const modeEl = $("#progstatus") as HTMLSpanElement;
const modelEl = $("#model") as HTMLSpanElement;
const agentsEl = $("#agents") as HTMLDivElement;
const thinkingEl = $("#thinking") as HTMLSpanElement;
const toBottomEl = $("#to-bottom") as HTMLButtonElement;
const choicesEl = $("#choices") as HTMLDivElement;
const menuButton = $("#btn-menu") as HTMLButtonElement;
const menuNameEl = $("#menu-name") as HTMLSpanElement;
const menuNoteEl = $("#menu-note") as HTMLSpanElement;
const linkEl = $("#sheet-link") as HTMLSpanElement;
const keyrowEl = $("#keyrow") as HTMLDivElement;
const pinnedKeysEl = $("#pinned-keys") as HTMLDivElement;
const schedEl = $("#sched") as HTMLDivElement;
const schedListEl = $("#sched-list") as HTMLDivElement;
const schedHoursEl = $("#sched-h") as HTMLInputElement;
const schedMinsEl = $("#sched-m") as HTMLInputElement;

// ── Rendering ────────────────────────────────────────────────────────────
// Turns are re-rendered on a rAF so a burst of output costs one DOM pass.
let renderQueued = false;
const conv = new Conversation(() => {
  if (renderQueued) return;
  renderQueued = true;
  // requestAnimationFrame never fires while the page is hidden, and phones
  // background a tab the moment the screen locks or the user switches apps.
  // Falling back to a timer keeps the thread built as output arrives, so
  // coming back shows a finished page instead of a frame of catch-up.
  const run = () => {
    renderQueued = false;
    render();
  };
  if (document.hidden) window.setTimeout(run, 120);
  else requestAnimationFrame(run);
});

// Diagnostics handle. The parse is heuristic — how a program repaints is not
// something it declares — so leave a way to inspect what it decided.
(window as unknown as { conv: Conversation }).conv = conv;

/** Rendered turn nodes, keyed by turn id, so a growing output block is
 *  updated in place instead of rebuilding the whole thread on every chunk. */
const nodes = new Map<number, HTMLElement>();

function findVisibleBlock(node: Element, viewportTop: number): Element {
  if (!node.classList.contains("transcript")) return node;
  for (const part of node.children) {
    if (part.getBoundingClientRect().bottom <= viewportTop + 1) continue;
    if (part.classList.contains("turn-text")) {
      for (const block of part.children) {
        if (block.getBoundingClientRect().bottom > viewportTop + 1)
          return block;
      }
    }
    return part;
  }
  return node;
}

function readingAnchor(): { node: Element; top: number } | null {
  if (pinnedToBottom) return null;
  const top = threadEl.getBoundingClientRect().top;
  const groups = transcript
    ? [turnsEl, pendingEl, liveBlocksEl]
    : [turnsEl, liveBlocksEl, pendingEl];
  for (const group of groups) {
    for (const node of group.children) {
      const rect = node.getBoundingClientRect();
      if (rect.bottom > top + 1) {
        const target = findVisibleBlock(node, top);
        return { node: target, top: target.getBoundingClientRect().top };
      }
    }
  }
  return null;
}

function paintTitle() {
  const session = knownSessions.find((item) => item.id === attachedId);
  const program = transcript?.source ?? conv.program;
  const name =
    program === "codex"
      ? "Codex"
      : program === "claude"
        ? "Claude Code"
        : program === "agy"
          ? "Antigravity CLI"
          : program;
  const path = session?.cwd?.split(/[\\/]/).filter(Boolean).pop();
  const label = session?.title || path;
  const nextText =
    mobileWorkspace.currentName() ??
    ([name, label].filter(Boolean).join(" · ") || "awei-work");
  mobileWorkspace.setTitle(nextText);
  projectLabel = nextText;
  paintMenuButton();
}

let projectLabel = "awei-work";

/** Two characters that tell projects apart: initials of a multi-word name,
 *  otherwise how the name starts. */
function shortName(name: string): string {
  const words = name.split(/[\s\-_./\\·]+/).filter(Boolean);
  const first = Array.from(words[0] ?? name);
  if (/[^\p{ASCII}]/u.test(first[0] ?? "")) return first.slice(0, 2).join("");
  const letters =
    words.length > 1 ? [first[0], Array.from(words[1])[0]] : first.slice(0, 2);
  return letters.join("").toUpperCase();
}

/** The button carries what the top bar used to: which project, and whether
 *  it is running, waiting for an answer, idle, or out of reach. */
function paintMenuButton() {
  const tone = statusEl.dataset.tone;
  const [state, note, label] =
    tone === "err"
      ? ["err", "断线", statusEl.textContent]
      : tone !== "ok"
        ? ["warn", "", statusEl.textContent]
        : attachedId === null
          ? ["off", "", "未打开终端"]
          : conv.choices.length > 0
            ? ["ask", "待选", "等待选择"]
            : !thinkingEl.hidden
              ? ["run", thinkingEl.dataset.clock ?? "", "运行中"]
              : ["idle", "", "空闲"];
  const short = lastAttachedId === null ? "≡" : shortName(projectLabel);
  if (menuNameEl.textContent !== short) menuNameEl.textContent = short;
  if (menuNoteEl.textContent !== note) menuNoteEl.textContent = note;
  if (menuButton.dataset.state !== state)
    menuButton.dataset.state = state ?? "";
  const full = `项目与操作，当前 ${projectLabel}，${label}`;
  if (menuButton.getAttribute("aria-label") !== full)
    menuButton.setAttribute("aria-label", full);
  linkEl.textContent = state === "run" ? "" : (label ?? "");
  linkEl.dataset.state = state;
}

/** An agent's conversation comes from its own record, sent right after the
 *  attach. Until it is here, or known not to exist, the screen is not shown in
 *  its place: the two look different and the page would visibly switch. */
const RECORD_WAIT_MS = 3000;
let recordTimer: number | null = null;

function awaitRecord(waiting: boolean) {
  if (recordTimer !== null) window.clearTimeout(recordTimer);
  recordTimer = waiting
    ? window.setTimeout(() => {
        awaitRecord(false);
        render();
      }, RECORD_WAIT_MS)
    : null;
  loadingHint.hidden = !waiting;
}

function render() {
  paintTitle();
  if (conv.choices.length > 0) loadingHint.hidden = true;
  const stick = pinnedToBottom;
  const anchor = !stick && !touching ? readingAnchor() : null;
  let contentChanged = transcript
    ? renderTranscript(transcript)
    : recordTimer === null && renderScreenTurns();
  // Where the unconfirmed bubble belongs depends on what it is waiting for.
  //
  // Under a transcript it is the QUESTION and #live-blocks is the reply being
  // written to it, so it has to come first — rendered last, your own message
  // appeared underneath the answer to it.
  //
  // On the screen path it really is the newest thing: the program's repaint is
  // what is on screen, and a bubble pushed above it would sit over content
  // older than itself. So the DOM order stands there.
  const order = transcript ? "transcript" : "screen";
  if (streamEl.dataset.order !== order) {
    streamEl.dataset.order = order;
    contentChanged = true;
  }
  if (paintLiveScreen()) contentChanged = true;
  if (!contentChanged) return;
  if (stick) {
    if (touching) deferredStick = true;
    else scrollToBottom();
  } else if (!touching && anchor?.node.isConnected) {
    const delta = anchor.node.getBoundingClientRect().top - anchor.top;
    if (Math.abs(delta) >= 1) adjustScrollTop(delta);
  }
}

/** Rendered transcript turns, keyed by message id. */
const transcriptNodes = new Map<string, HTMLElement>();

/** The agent conversation, straight from the agent's own record of it.
 *
 *  Nothing here is inferred: who said what, what the agent thought, and which
 *  tools it ran are all stated. That is the whole point of reading the
 *  transcript instead of the screen. */
function renderTranscript(t: TranscriptMsg): boolean {
  let changed = false;
  if (nodes.size > 0) {
    for (const node of nodes.values()) node.remove();
    nodes.clear();
    changed = true;
  }
  const live = new Set<string>();
  // Placed in transcript order, not in the order the ids were first seen.
  // Appending new nodes only was fine while messages could nothing but arrive
  // at the end; anything else (a turn dropped and coming back, an id reused,
  // rows read in a different order) put a message in the wrong place and left
  // it there for the rest of the session.
  let prev: HTMLElement | null = null;
  for (const message of t.messages) {
    live.add(message.id);
    let node = transcriptNodes.get(message.id);
    if (!node) {
      node = document.createElement("div");
      transcriptNodes.set(message.id, node);
      changed = true;
    }
    if (paintTranscriptMessage(node, message)) changed = true;
    const target: ChildNode | null = prev
      ? prev.nextSibling
      : turnsEl.firstChild;
    if (node !== target) {
      turnsEl.insertBefore(node, target);
      changed = true;
    }
    prev = node;
  }
  for (const [id, node] of transcriptNodes) {
    if (live.has(id)) continue;
    node.remove();
    transcriptNodes.delete(id);
    changed = true;
  }
  return changed;
}

/** Prose the agent wrote, as Markdown.
 *
 *  The screen path is left alone: what it carries is Markdown the TUI already
 *  drew. */
function proseNode(text: string): HTMLElement {
  const body = document.createElement("div");
  body.className = "turn-text";
  renderMarkdown(body, text);
  return body;
}

type ToolPart = Extract<TranscriptPart, { kind: "tool" }>;

/** Whether `next` repeats `prev` closely enough to share its row. A clipped or
 *  missing subject does not identify the command, so the output must match. */
function repeatsTool(prev: ToolPart, next: ToolPart): boolean {
  if (prev.name !== next.name || prev.subject !== next.subject) return false;
  if (next.subject && !next.subject.endsWith("…")) return true;
  return next.output != null && sameToolResult(prev, next);
}

function sameToolResult(a: ToolPart, b: ToolPart): boolean {
  return (
    a.output === b.output && a.failed === b.failed && a.elided === b.elided
  );
}

function toolState(runs: ToolPart[]): string {
  const last = runs[runs.length - 1];
  if (last.output == null && !last.failed) return "等待结果";
  const failures = runs.filter((run) => run.failed).length;
  if (failures > 0) return runs.length === 1 ? "失败" : `${failures} 次失败`;
  const lines =
    (last.output ? last.output.split("\n").length : 0) + (last.elided ?? 0);
  return lines > 0 ? `${lines} 行` : "无输出";
}

/** One command on one line; what it printed is behind a tap. Consecutive runs
 *  of the same command share the row, and identical results are shown once. */
function toolNode(runs: ToolPart[]): HTMLElement {
  const part = runs[0];
  const box = document.createElement("details");
  box.className = runs.some((run) => run.failed) ? "tool failed" : "tool";

  const head = document.createElement("summary");
  head.className = "tool-head";
  const addText = (className: string, text: string) => {
    const node = document.createElement("span");
    node.className = className;
    node.textContent = text;
    head.appendChild(node);
  };
  addText("tool-name", part.name);
  if (part.subject) addText("tool-subject", part.subject);
  if (runs.length > 1) addText("tool-count", `×${runs.length}`);
  addText("tool-state", toolState(runs));
  box.appendChild(head);

  const results = runs.filter(
    (run, index) =>
      run.output && (index === 0 || !sameToolResult(runs[index - 1], run)),
  );
  for (const run of results) {
    const result = document.createElement("div");
    result.className = "tool-result";
    const out = document.createElement("pre");
    out.className = "tool-out";
    out.textContent = run.output ?? "";
    const actions = document.createElement("div");
    actions.className = "tool-actions";
    actions.append(
      viewButton(
        () => part.subject ?? part.name,
        () => out.textContent ?? "",
      ),
      copyButton(() => out.textContent ?? ""),
    );
    result.append(out, actions);
    // Say what is missing rather than quietly showing less than there was.
    if (run.elided) {
      const more = document.createElement("div");
      more.className = "tool-more";
      more.textContent = `另有 ${run.elided} 行，请在桌面查看`;
      result.appendChild(more);
    }
    box.appendChild(result);
  }
  return box;
}

/** A stretch of different commands with no words between them: one row that
 *  says how it went. It takes the place of the first row at the same height,
 *  so a second command does not move the text. */
function stepsNode(rows: { runs: ToolPart[]; node: HTMLElement }[]) {
  const box = document.createElement("details");
  box.className = "steps";
  const head = document.createElement("summary");
  head.className = "tool-head";
  const calls = rows.flatMap((row) => row.runs);
  const last = calls[calls.length - 1];
  const failures = calls.filter((call) => call.failed).length;
  const running = last.output == null && !last.failed;
  const names = new Map<string, number>();
  for (const call of calls)
    names.set(call.name, (names.get(call.name) ?? 0) + 1);
  const detail = running
    ? [last.name, last.subject].filter(Boolean).join(" ")
    : Array.from(names, ([name, count]) =>
        count > 1 ? `${name} ×${count}` : name,
      ).join(" · ");
  for (const [className, text] of [
    ["tool-name", `${calls.length} 步`],
    ["tool-subject", detail],
    ["steps-failed", failures > 0 ? `${failures} 步失败` : ""],
    ["tool-state", running ? "运行中" : "完成"],
  ]) {
    if (text === "") continue;
    const node = document.createElement("span");
    node.className = className;
    node.textContent = text;
    head.appendChild(node);
  }
  box.append(head, ...rows.map((row) => row.node));
  return box;
}

function paintTranscriptMessage(
  node: HTMLElement,
  m: TranscriptMessage,
): boolean {
  if (sameTranscriptMessage(transcriptPainted.get(node), m)) return false;
  transcriptPainted.set(node, m);
  const parts = m.parts ?? [];
  // `transcript` marks prose the agent WROTE, as opposed to output a
  // program PAINTED. They are different kinds of text and get different
  // typography: one is a message, the other is a terminal.
  node.className = m.role === "user" ? "turn sent" : "turn output transcript";
  if (m.role === "user") {
    if (node.textContent !== m.text) node.textContent = m.text;
    return true;
  }
  const content = document.createDocumentFragment();

  // A turn is prose, the tools that prose led to, then more prose. Drawing all
  // of the text and then all of the chips was the same turn in the wrong
  // order: every command sat under the whole answer instead of where it ran,
  // so the phone showed the writing in one lump and the commands in another
  // while the desktop showed them interleaved.
  //
  // A user turn carries no parts — its whole content is `text` — and the
  // fallback also covers a transcript from a server that predates `parts`.
  if (parts.length > 0) {
    let rows: { runs: ToolPart[]; node: HTMLElement }[] = [];
    const flushRows = () => {
      if (rows.length === 0) return;
      const key = rows[0].node.dataset.key ?? "";
      let item = rows[0].node;
      if (rows.length > 1) {
        const steps = stepsNode(rows);
        steps.dataset.key = key;
        // Someone reading the only command so far keeps it open in the group.
        const single = Array.from(node.children).find(
          (child) =>
            child instanceof HTMLDetailsElement &&
            child.classList.contains("tool") &&
            child.dataset.key === key,
        ) as HTMLDetailsElement | undefined;
        if (single?.open) {
          steps.open = true;
          rows[0].node.setAttribute("open", "");
        }
        item = steps;
      }
      content.appendChild(item);
      rows = [];
    };
    for (let index = 0; index < parts.length; index++) {
      const part = parts[index];
      const key = `part-${index}`;
      if (part.kind === "text") {
        flushRows();
        const item = proseNode(part.text);
        item.dataset.key = key;
        content.appendChild(item);
        continue;
      }
      const runs = [part];
      for (;;) {
        const next = parts[index + 1];
        if (next?.kind !== "tool" || !repeatsTool(runs[runs.length - 1], next))
          break;
        runs.push(next);
        index++;
      }
      const row = toolNode(runs);
      row.dataset.key = key;
      rows.push({ runs, node: row });
    }
    flushRows();
  } else if (m.text) {
    content.appendChild(proseNode(m.text));
  }
  // What the agent worked through before answering. Set apart rather than
  // hidden: it is the most useful thing on the screen when an answer looks
  // wrong, and the most skippable when it does not.
  if (m.reasoning) {
    const think = document.createElement("details");
    think.className = "turn-think";
    think.dataset.key = "reasoning";
    const summary = document.createElement("summary");
    summary.textContent = "思考过程";
    const text = document.createElement("div");
    renderMarkdown(text, m.reasoning);
    think.append(summary, text);
    content.appendChild(think);
  }
  patchChildren(node, Array.from(content.childNodes));
  return true;
}

const transcriptPainted = new WeakMap<HTMLElement, TranscriptMessage>();

function sameTranscriptMessage(
  a: TranscriptMessage | undefined,
  b: TranscriptMessage,
): boolean {
  if (
    !a ||
    a.role !== b.role ||
    a.text !== b.text ||
    a.reasoning !== b.reasoning
  )
    return false;
  const left = a.parts ?? [];
  const right = b.parts ?? [];
  return (
    left.length === right.length &&
    left.every((part, index) => {
      const other = right[index];
      if (part.kind === "text")
        return other.kind === "text" && part.text === other.text;
      return (
        other.kind === "tool" &&
        part.name === other.name &&
        part.subject === other.subject &&
        part.output === other.output &&
        part.failed === other.failed &&
        part.elided === other.elided
      );
    })
  );
}

function renderScreenTurns(): boolean {
  let changed = false;
  if (transcriptNodes.size > 0) {
    for (const node of transcriptNodes.values()) node.remove();
    transcriptNodes.clear();
    changed = true;
  }
  const live = new Set<number>();

  for (const turn of conv.turns) {
    live.add(turn.id);
    let node = nodes.get(turn.id);
    if (!node) {
      node = document.createElement("div");
      nodes.set(turn.id, node);
      turnsEl.appendChild(node);
      changed = true;
    }
    if (paint(node, turn)) changed = true;
  }
  for (const [id, node] of nodes) {
    if (live.has(id)) continue;
    node.remove();
    nodes.delete(id);
    changed = true;
  }
  return changed;
}

/** The part of the conversation still on a full-screen program's screen.
 *
 *  These are the same bubbles as the history above, in the same column: there
 *  is no separate "screen" view, because a screen is not something the reader
 *  should have to think about. The split is purely mechanical — history is
 *  appended once and left alone, this part is rebuilt whenever the program
 *  repaints — and between them they cover the conversation exactly once. */
function paintLiveScreen(): boolean {
  let bubblesChanged = false;
  // Under a transcript the screen is not the conversation and must not be
  // rendered as one - it would repeat what the transcript already says. Two
  // exceptions, both of them things the transcript cannot know yet:
  //
  //   a pending menu - what it is asking ("create this file", and the diff
  //   that goes in it) exists only on the screen;
  //
  //   the reply being written - the agent records a step when the step ENDS,
  //   so until then its text is only on screen (see `currentDraft`).
  const blocks =
    !transcript && recordTimer === null
      ? conv.liveBlocks
      : conv.choices.length > 0
        ? conv.promptBlocks
        : [];
  const draft =
    transcript && conv.choices.length === 0 ? currentDraft(transcript) : null;
  const sig = JSON.stringify([blocks, draft]);
  if (liveBlocksEl.dataset.sig !== sig) {
    liveBlocksEl.dataset.sig = sig;
    bubblesChanged = true;
    const items = blocks.map((b) => {
      const node = document.createElement("div");
      node.className = b.role === "user" ? "turn sent" : outputClass(b.lines);
      node.textContent = b.lines.join("\n");
      return node;
    });
    if (draft !== null) {
      const node = document.createElement("div");
      node.className = "turn output transcript";
      const text = document.createElement("div");
      text.className = "turn-text draft";
      text.textContent = draft;
      node.appendChild(text);
      items.push(node);
    }
    patchChildren(liveBlocksEl, items);
  }

  // Sent, but not yet accounted for by whichever source owns the conversation.
  // Rendered last, because it is the newest thing in it.
  const pending = transcript
    ? awaitingTranscript.map((a) => a.text)
    : conv.pending;
  const psig = JSON.stringify(pending);
  if (pendingEl.dataset.sig !== psig) {
    pendingEl.dataset.sig = psig;
    bubblesChanged = true;
    pendingEl.replaceChildren(
      ...pending.map((text) => {
        const node = document.createElement("div");
        node.className = "turn sent unconfirmed";
        node.textContent = text;
        return node;
      }),
    );
  }

  // Of everything a program pins to its status bar, only the mode changes what
  // sending a message DOES, so it stays in view; the rest is behind the menu.
  // The transcript states these; the screen only ever guessed them off a
  // status bar it had to find first, so its half is what needs holding.
  const mode = transcript?.mode ?? held("mode", conv.mode);
  const status = transcript?.model ?? held("status", conv.status);
  if (modeEl.textContent !== (mode ?? "")) modeEl.textContent = mode ?? "";
  modeEl.hidden = !mode;
  if (modelEl.textContent !== (status ?? ""))
    modelEl.textContent = status ?? "";

  paintThinking();
  paintChoices();
  paintSendButton();

  // The tab strip (Claude Code's running subagents), kept independent of the
  // bubbles: a chip row above the composer, not a conversation block.
  const agents = conv.agents;
  const asig = agents.join("\n");
  if (agentsEl.dataset.sig !== asig) {
    agentsEl.dataset.sig = asig;
    if (agents.length === 0) {
      agentsEl.hidden = true;
      agentsEl.replaceChildren();
    } else {
      agentsEl.hidden = false;
      agentsEl.replaceChildren(
        ...agents.map((text) => {
          const node = document.createElement("span");
          node.className = "agent-chip";
          node.textContent = text;
          return node;
        }),
      );
    }
  }
  return bubblesChanged;
}

/** How long a value read off the screen survives a frame that failed to
 *  observe it.
 *
 *  The spinner and the status bar are parsed out of whatever frame happened to
 *  be captured, and a frame caught mid-repaint simply does not contain them.
 *  Treating that as "it stopped" hid the indicator for one frame and showed it
 *  again on the next, which is a flicker, and because both sit in the composer
 *  it shifted the whole thread each time. These are states that hold until
 *  something contradicts them, not measurements taken per frame. */
const SCREEN_STATE_GRACE_MS = 2000;

const lastSeen = new Map<string, { value: string; at: number }>();
let heldTimer: number | null = null;

/** Carry the last observed value through a short gap in observation. */
function held(key: string, value: string | null): string | null {
  if (value !== null) {
    lastSeen.set(key, { value, at: Date.now() });
    return value;
  }
  const previous = lastSeen.get(key);
  if (previous && Date.now() - previous.at < SCREEN_STATE_GRACE_MS) {
    if (heldTimer === null) {
      heldTimer = window.setTimeout(
        () => {
          heldTimer = null;
          render();
        },
        SCREEN_STATE_GRACE_MS - (Date.now() - previous.at),
      );
    }
    return previous.value;
  }
  lastSeen.delete(key);
  return null;
}

/** Drop a held value now, for the moments something does contradict it. */
function forgetHeld(key: string) {
  lastSeen.delete(key);
}

/** What the program is doing right now, and for how long.
 *
 *  Kept out of the bubbles on purpose: "thinking for 12s" is a state that is
 *  true until it is not, and pushing each repaint of it into the conversation
 *  would bury the conversation in its own progress bar. */
function paintThinking() {
  updateThinking();
  paintMenuButton();
}

function updateThinking() {
  if (attachedId === null || pendingAttachId !== null) {
    forgetHeld("thinking");
    thinkingEl.hidden = true;
    thinkingEl.dataset.sig = "";
    return;
  }
  // Two sources, and the order matters. The transcript knows when the turn
  // STARTED, so the page can count up on its own instead of being told an
  // elapsed time on every poll - but it only learns of a turn when the agent
  // writes a step out, which is a beat late. The screen's own spinner is live.
  // So: prefer the transcript when it says a turn is open, and fall back to
  // the screen the rest of the time INCLUDING under a transcript, which is
  // what makes "thinking" appear during an ordinary reply.
  const working = transcript?.working;
  let t: typeof conv.thinking;
  if (working) {
    t = {
      label: "思考中",
      seconds: Math.max(0, Math.round((Date.now() - working.since) / 1000)),
    };
    // Between two steps neither source may report; the last value bridges it.
    held("thinking", `${t.label}:${t.seconds}`);
  } else {
    // The screen's spinner, held across the frames that miss it.
    const seen = conv.thinking;
    const carried = held(
      "thinking",
      seen ? `${seen.label}:${seen.seconds ?? ""}` : null,
    );
    if (carried === null) {
      t = null;
    } else {
      const cut = carried.lastIndexOf(":");
      const seconds = carried.slice(cut + 1);
      t = {
        label: carried.slice(0, cut),
        seconds: seconds === "" ? null : Number(seconds),
      };
    }
  }
  if (!t) {
    thinkingEl.hidden = true;
    thinkingEl.dataset.sig = "";
    return;
  }
  const sig = `${t.label}:${t.seconds ?? ""}`;
  if (thinkingEl.dataset.sig !== sig) {
    thinkingEl.dataset.sig = sig;
    const elapsed = t.seconds === null ? null : formatElapsed(t.seconds);
    const full = elapsed === null ? t.label : `${t.label} · ${elapsed}`;
    thinkingEl.textContent =
      t.seconds === null ? t.label : formatClock(t.seconds);
    thinkingEl.dataset.clock = t.seconds === null ? "" : formatClock(t.seconds);
    thinkingEl.title = full;
    thinkingEl.setAttribute("aria-label", full);
  }
  thinkingEl.hidden = false;
}

function formatClock(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function formatElapsed(seconds: number): string {
  if (seconds < 60) return `${seconds}秒`;
  const m = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${m}分` : `${m}分${rest}秒`;
}

/** A numbered menu the program is offering, as buttons.
 *
 *  The program is waiting on a single keystroke, so a tap sends exactly that
 *  digit - the same thing the desktop keyboard would send. The options are not
 *  also rendered as bubbles: the question above them still is, and showing the
 *  answers twice reads as the program having said everything twice. */
function paintChoices() {
  const choices = conv.choices;
  const sig = JSON.stringify(choices);
  if (choicesEl.dataset.sig === sig) {
    choicesEl.hidden = choices.length === 0;
    return;
  }
  choicesEl.dataset.sig = sig;
  if (choices.length === 0) {
    choicesEl.hidden = true;
    choicesEl.replaceChildren();
    return;
  }
  choicesEl.hidden = false;
  patchChildren(
    choicesEl,
    choices.map((c) => {
      const btn = document.createElement("button");
      btn.className = c.selected ? "choice-btn selected" : "choice-btn";
      btn.type = "button";
      btn.dataset.key = c.key;
      const key = document.createElement("span");
      key.className = "choice-key";
      key.textContent = c.key;
      const text = document.createElement("span");
      text.className = "choice-label";
      text.textContent = c.label;
      if (c.detail) {
        // "选项 A" on its own is not a choice anyone can make; the program
        // printed a description under it and that is the half that decides.
        const detail = document.createElement("span");
        detail.className = "choice-detail";
        detail.textContent = c.detail;
        text.appendChild(detail);
      }
      btn.append(key, text);
      btn.addEventListener("click", () => {
        // The menu is answered with the digit alone; these tools act on the
        // keypress and do not wait for Enter.
        const key = btn.dataset.key;
        if (!key || !writePty(key)) return;
        conv.noteSent(key);
        followToBottom();
      });
      return btn;
    }),
  );
}

/** How long until a queued command runs, for the list. */
function untilText(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const sec = total % 60;
  if (h > 0) return `${h}小时${m}分后`;
  if (m > 0) return `${m}分${sec}秒后`;
  return `${sec}秒后`;
}

function paintSchedules() {
  const now = Date.now();
  patchChildren(
    schedListEl,
    schedules.map((job) => {
      const row = document.createElement("div");
      row.className = "sched-item";
      row.dataset.key = String(job.id);

      const when = document.createElement("span");
      when.className = "sched-when";
      when.textContent = job.paused
        ? "待桌面绑定终端"
        : job.running
          ? "执行中"
          : job.finished
            ? "已结束"
            : untilText(job.fire_at - now);
      row.appendChild(when);

      const cmd = document.createElement("span");
      cmd.className = "sched-cmd";
      const target =
        job.target === "codex"
          ? "Codex 后台"
          : job.target === "claude"
            ? "Claude Code 后台"
            : job.target === "agy"
              ? "Anti 后台"
              : job.target === "pet"
                ? "宠物提示"
                : `终端 #${job.leaf_id}`;
      cmd.textContent = `${target}${job.daily_time ? ` · 每天 ${job.daily_time}` : ""}：${job.command}`;
      row.appendChild(cmd);

      const drop = document.createElement("button");
      drop.type = "button";
      drop.className = "sched-drop";
      drop.textContent = "✕";
      drop.setAttribute("aria-label", "取消");
      drop.addEventListener("click", () => {
        if (!ws || ws.readyState !== WebSocket.OPEN) {
          toast("连接已断开，任务未取消");
          return;
        }
        send({ scheduleCancel: job.id });
      });
      row.appendChild(drop);
      return row;
    }),
  );
  if (schedules.length === 0) {
    const empty = document.createElement("div");
    empty.className = "sched-empty";
    empty.textContent = "没有排队的命令";
    schedListEl.appendChild(empty);
  }
}

/** Tick the countdowns while the panel is open, and only then: a timer
 *  running behind a closed panel is exactly the cost this page avoids. */
let schedTimer = 0;
function setSchedOpen(open: boolean) {
  schedEl.hidden = !open;
  $("#btn-sched").setAttribute("aria-expanded", String(open));
  if (open) {
    paintSchedules();
    if (!schedTimer) schedTimer = window.setInterval(paintSchedules, 1000);
    if (pinnedToBottom) scrollToBottom();
  } else if (schedTimer) {
    window.clearInterval(schedTimer);
    schedTimer = 0;
  }
}

/** The last user message the transcript currently carries, or null. */
function lastUserId(t: TranscriptMsg | null): string | null {
  if (!t) return null;
  for (let i = t.messages.length - 1; i >= 0; i--) {
    if (t.messages[i].role === "user") return t.messages[i].id;
  }
  return null;
}

/** Whether the transcript has recorded this send.
 *
 *  Two rules, and both exist because the bubble disappearing is worse than it
 *  lingering: the message must have been recorded AFTER the send, and it must
 *  match the way an echo matches.
 *
 *  Scanning the whole tail for a substring answered a different question -
 *  "has the user ever said something containing this" - and anything said
 *  twice ("1", "继续", "ok", or any text inside an earlier message) matched a
 *  turn that predated the send. The entry was dropped, the transcript never
 *  actually gained the new message, and the bubble was simply never drawn. */
function transcriptRecorded(t: TranscriptMsg, a: Awaiting): boolean {
  const want = collapse(a.text);
  if (want === "") return true;
  // An anchor the transcript no longer carries (a switched session, a
  // compaction) cannot bound the scan, so fall back to scanning all of it
  // rather than holding the bubble forever.
  const anchored =
    a.afterId !== null && t.messages.some((m) => m.id === a.afterId);
  let after = !anchored;
  for (const m of t.messages) {
    if (!after) {
      if (m.id === a.afterId) after = true;
      continue;
    }
    if (m.role !== "user") continue;
    if (sameMessage(collapse(m.text), want)) return true;
    // The agent records an attached image as a placeholder, not as its path.
    if (a.text !== a.draftText && /\[Image #\d+\]/.test(m.text)) {
      const said = collapse(m.text.replace(/\[Image #\d+\]/g, " "));
      const draft = collapse(a.draftText);
      if (draft === "" || said.includes(draft)) return true;
    }
  }
  return false;
}

const AWAITING_COMMAND_MS = 8_000;
const AWAITING_IDLE_MS = 45_000;

/** Drop sends the agent will never record: a slash command it handled itself,
 *  or a line a menu consumed. Order settles the rest - messages are recorded
 *  in the order they were sent, so one that landed vouches for those before. */
function settleAwaiting(t: TranscriptMsg, entries: Awaiting[]): Awaiting[] {
  let settled = -1;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (transcriptRecorded(t, entries[i])) {
      settled = i;
      break;
    }
  }
  const now = Date.now();
  const busy = t.working != null || conv.thinking !== null;
  return entries.slice(settled + 1).filter((a) => {
    const age = now - a.at;
    if (/^[/!]/.test(a.draftText.trim())) return age < AWAITING_COMMAND_MS;
    return busy || age < AWAITING_IDLE_MS;
  });
}

let awaitingTimer: number | null = null;
function scheduleAwaitingExpiry() {
  if (awaitingTimer !== null || awaitingTranscript.length === 0) return;
  awaitingTimer = window.setTimeout(() => {
    awaitingTimer = null;
    if (!transcript || awaitingTranscript.length === 0) return;
    const before = awaitingTranscript.length;
    awaitingTranscript = settleAwaiting(transcript, awaitingTranscript);
    if (awaitingTranscript.length !== before) render();
    scheduleAwaitingExpiry();
  }, 2_000);
}

/** Whether the agent is mid-turn, by any account.
 *
 *  `awaitingTranscript` counts too: a message this page sent that the
 *  transcript has not recorded is a turn about to happen, and the screen is
 *  the only place its reply exists yet. Without it the reply blinked out
 *  every time the spinner missed a frame. */
function isTurnInFlight(): boolean {
  return (
    transcript?.working != null ||
    conv.thinking !== null ||
    awaitingTranscript.length > 0
  );
}

/** How many transcript turns to check the draft against. The overlap is always
 *  at the end of the conversation. */
const SETTLED_LOOKBACK = 3;
/** How much of a draft identifies it: enough to be unique, short enough to be
 *  on screen before the rest is written. */
const DRAFT_HEAD = 24;
/** A row that is gone again within this time was a repaint, not a reply. */
const DRAFT_SETTLE_MS = 350;

let shownDraft: string | null = null;
let draftCandidate: { head: string; since: number } | null = null;
let draftTimer: number | null = null;

/** Letters and digits only: the screen draws Markdown, the record keeps it. */
function bareText(text: string): string {
  return text.replace(/[^\p{L}\p{N}]/gu, "");
}

/** The reply being written, held steady: it appears once it has lasted, and
 *  stays until the transcript has it, whatever single frames say. */
function currentDraft(t: TranscriptMsg): string | null {
  if (!isTurnInFlight()) {
    shownDraft = null;
    draftCandidate = null;
    return null;
  }
  const recorded = t.messages
    .slice(-SETTLED_LOOKBACK)
    .map((message) => bareText(message.text));
  const isRecorded = (text: string) => {
    const head = bareText(text).slice(0, DRAFT_HEAD);
    return head === "" || recorded.some((entry) => entry.includes(head));
  };
  if (shownDraft !== null && isRecorded(shownDraft)) shownDraft = null;
  const seen = conv.draft;
  if (seen === null || isRecorded(seen)) {
    draftCandidate = null;
    return shownDraft;
  }
  const head = bareText(seen).slice(0, DRAFT_HEAD);
  if (shownDraft !== null) {
    const shownHead = bareText(shownDraft).slice(0, DRAFT_HEAD);
    if (head.startsWith(shownHead) || shownHead.startsWith(head)) {
      if (seen.length >= shownDraft.length) shownDraft = seen;
      return shownDraft;
    }
  }
  if (
    !draftCandidate ||
    !(
      head.startsWith(draftCandidate.head) ||
      draftCandidate.head.startsWith(head)
    )
  )
    draftCandidate = { head, since: Date.now() };
  const wait = DRAFT_SETTLE_MS - (Date.now() - draftCandidate.since);
  if (wait <= 0) {
    shownDraft = seen;
  } else if (draftTimer === null) {
    draftTimer = window.setTimeout(() => {
      draftTimer = null;
      render();
    }, wait);
  }
  return shownDraft;
}

/** Runs of whitespace collapsed, for tolerant comparison. */
function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Signature of what a node currently shows, so unchanged turns are skipped. */
const painted = new WeakMap<HTMLElement, string>();

function paint(node: HTMLElement, turn: Turn): boolean {
  const sig =
    turn.kind === "sent" || turn.kind === "note"
      ? `${turn.kind}:${turn.text}`
      : `output:${JSON.stringify(turn.lines)}:${turn.open}`;
  if (painted.get(node) === sig) return false;
  painted.set(node, sig);

  if (turn.kind === "sent") {
    node.className = "turn sent";
    node.textContent = turn.text;
    return true;
  }
  if (turn.kind === "note") {
    node.className = "turn note";
    node.textContent = turn.text;
    return true;
  }
  node.className = `${outputClass(turn.lines)}${turn.open ? " live" : ""}`;
  node.textContent = turn.lines.join("\n");
  return true;
}

function outputClass(lines: string[]): string {
  const grid = lines.some((line) =>
    /^\s*(?:diff --git|@@|[+-]{3} [ab]\/|[├└│])|\S[ \t]{3,}\S|\|.+\|/.test(
      line,
    ),
  );
  return grid ? "turn output grid" : "turn output";
}

/** Advance the working indicator between transcript polls.
 *
 *  The transcript reports when the turn started, not how long it has run, so
 *  the count-up happens here. Stopped as soon as nothing is running: a timer
 *  ticking behind an idle session is exactly the kind of cost this page is
 *  supposed not to have. */
let workingTimer = 0;
function startWorkingTicker() {
  if (workingTimer) return;
  workingTimer = window.setInterval(() => {
    if (
      !transcript?.working ||
      attachedId === null ||
      pendingAttachId !== null
    ) {
      window.clearInterval(workingTimer);
      workingTimer = 0;
      return;
    }
    paintThinking();
  }, 1000);
}

const UNPIN_DISTANCE_PX = 24;
const REPIN_DISTANCE_PX = 16;
const WHEEL_GESTURE_MS = 600;
const MOMENTUM_WINDOW_MS = 350;
const TOUCHEND_MOMENTUM_MS = 1200;

function distanceFromBottom(): number {
  return Math.max(
    0,
    threadEl.scrollHeight - threadEl.scrollTop - threadEl.clientHeight,
  );
}

/** Whether new output should pull the view down with it.
 *
 *  Unpin immediately on any upward scroll off the bottom so live updates never
 *  yank the reader back down; only re-pin once they scroll back to the bottom.
 *  Keep tracking through touch drags and post-fling momentum, while ignoring
 *  programmatic scrollTop writes. */
let pinnedToBottom = true;
let touching = false;
let deferredStick = false;
let userScrollUntil = 0;
let programmaticScrollUntil = 0;
let lastScrollTop = 0;

function scrollToBottom() {
  deferredStick = false;
  const target = Math.max(0, threadEl.scrollHeight - threadEl.clientHeight);
  if (Math.abs(threadEl.scrollTop - target) < 1) {
    lastScrollTop = threadEl.scrollTop;
    return;
  }
  programmaticScrollUntil = performance.now() + 120;
  threadEl.scrollTop = target;
  lastScrollTop = threadEl.scrollTop;
}

function adjustScrollTop(delta: number) {
  programmaticScrollUntil = performance.now() + 120;
  threadEl.scrollTop += delta;
  lastScrollTop = threadEl.scrollTop;
}

threadEl.addEventListener(
  "touchstart",
  (event) => {
    // A repaint can remove the node under the finger, and its touchend then
    // never bubbles up to the thread.
    event.target?.addEventListener("touchend", endTouch, { once: true });
    event.target?.addEventListener("touchcancel", endTouch, { once: true });
    touching = true;
    deferredStick = false;
    programmaticScrollUntil = 0;
    userScrollUntil = performance.now() + TOUCHEND_MOMENTUM_MS;
    lastScrollTop = threadEl.scrollTop;
  },
  { passive: true },
);
threadEl.addEventListener(
  "touchmove",
  () => {
    touching = true;
    programmaticScrollUntil = 0;
    userScrollUntil = performance.now() + TOUCHEND_MOMENTUM_MS;
  },
  { passive: true },
);
const endTouch = () => {
  if (!touching) return;
  touching = false;
  userScrollUntil = performance.now() + TOUCHEND_MOMENTUM_MS;
  if (deferredStick && pinnedToBottom) {
    deferredStick = false;
    scrollToBottom();
  }
};
threadEl.addEventListener("touchend", endTouch, { passive: true });
threadEl.addEventListener("touchcancel", endTouch, { passive: true });
threadEl.addEventListener(
  "wheel",
  () => {
    programmaticScrollUntil = 0;
    userScrollUntil = performance.now() + WHEEL_GESTURE_MS;
  },
  { passive: true },
);
threadEl.addEventListener(
  "pointerdown",
  (event) => {
    if (event.pointerType === "touch") return;
    programmaticScrollUntil = 0;
    userScrollUntil = performance.now() + TOUCHEND_MOMENTUM_MS;
    lastScrollTop = threadEl.scrollTop;
  },
  { passive: true },
);
threadEl.addEventListener(
  "scroll",
  () => {
    const now = performance.now();
    const currentTop = threadEl.scrollTop;
    const delta = currentTop - lastScrollTop;
    lastScrollTop = currentTop;

    const isUser = touching || now <= userScrollUntil;
    if (!isUser || now <= programmaticScrollUntil) return;

    if (!touching) {
      userScrollUntil = Math.max(userScrollUntil, now + MOMENTUM_WINDOW_MS);
    }

    const dist = distanceFromBottom();
    if (pinnedToBottom) {
      if (
        (delta < -1 && dist > 6) ||
        (delta <= 0 && dist > UNPIN_DISTANCE_PX)
      ) {
        deferredStick = false;
        setPinned(false);
      }
    } else if (dist <= REPIN_DISTANCE_PX && (delta > 0 || dist <= 4)) {
      setPinned(true);
    }
  },
  { passive: true },
);

// Opening a block at the bottom grows the thread below the reader. Following it
// would scroll away what was just opened.
threadEl.addEventListener(
  "toggle",
  (event) => {
    if (!(event.target instanceof HTMLDetailsElement)) return;
    const dist = distanceFromBottom();
    if (event.target.open && dist > REPIN_DISTANCE_PX) setPinned(false);
    else if (!event.target.open && dist <= REPIN_DISTANCE_PX) setPinned(true);
  },
  true,
);

function setPinned(next: boolean) {
  if (pinnedToBottom === next) return;
  pinnedToBottom = next;
  if (!next) deferredStick = false;
  toBottomEl.hidden = next;
}

/** Pin and jump, for the moments that are always meant to land at the bottom:
 *  sending a message, answering a menu, tapping back-to-bottom. */
function followToBottom() {
  touching = false;
  userScrollUntil = 0;
  setPinned(true);
  scrollToBottom();
}

// ── Soft keyboard ────────────────────────────────────────────────────────
// iOS keeps the layout viewport at full height and shrinks only the visual
// viewport, so the composer ends up behind the keyboard. Pin the app to the
// visual viewport instead.
const viewport = window.visualViewport;
if (viewport) {
  let viewportQueued = false;
  let lastVp = { height: -1, width: -1, top: -1, left: -1 };
  const applyViewport = () => {
    viewportQueued = false;
    if ((viewport.scale ?? 1) > 1.01) return;
    const height = Math.round(viewport.height);
    const width = Math.round(viewport.width);
    const top = Math.round(viewport.offsetTop);
    const left = Math.round(viewport.offsetLeft);
    if (
      height === lastVp.height &&
      width === lastVp.width &&
      top === lastVp.top &&
      left === lastVp.left
    )
      return;
    const heightChanged = height !== lastVp.height;
    lastVp = { height, width, top, left };
    app.style.setProperty("--app-height", `${height}px`);
    app.style.setProperty("--app-width", `${width}px`);
    app.style.setProperty("--app-top", `${top}px`);
    app.style.setProperty("--app-left", `${left}px`);
    app.dataset.keyboard = String(window.innerHeight - height > 100);
    if (heightChanged && pinnedToBottom && !touching) scrollToBottom();
  };
  const queueViewport = () => {
    if (viewportQueued) return;
    viewportQueued = true;
    requestAnimationFrame(applyViewport);
  };
  viewport.addEventListener("resize", queueViewport);
  viewport.addEventListener("scroll", queueViewport);
  window.addEventListener("resize", queueViewport);
  applyViewport();
}

new ResizeObserver(() => {
  if (pinnedToBottom && !touching) scrollToBottom();
}).observe(threadEl);

// ── WebSocket ────────────────────────────────────────────────────────────
const proto = location.protocol === "https:" ? "wss:" : "ws:";
const wsUrl = `${proto}//${location.host}/ws`;
let ws: WebSocket | null = null;
let attachedId: number | null = null;
let lastAttachedId: number | null = null;
let pendingAttachId: number | null = null;
let reconnectTimer: number | null = null;
let reconnectDelay = 1000;
let wsSeq = 0;
/** True between "attached" and the seed frame the server sends after it. */
let seedPending = false;
let lastMessageAt = 0;
let connectStartedAt = 0;
let checkingSession = false;
/** The terminal that exited in front of the user. Nothing else is opened in its
 *  place: what is typed next would go to a different project. */
let exitedLeafId: number | null = null;
/** Set while a reconnect still shows the conversation from before it. */
let staleTranscriptTimer: number | null = null;

function clearStaleTranscript() {
  if (staleTranscriptTimer !== null) window.clearTimeout(staleTranscriptTimer);
  staleTranscriptTimer = null;
}

/** A failed WebSocket upgrade never says why, so ask over HTTP whether it was
 *  the login that expired. */
async function checkSession() {
  if (checkingSession) return;
  checkingSession = true;
  try {
    const res = await fetch("/session", {
      cache: "no-store",
      credentials: "same-origin",
    });
    if (res.status === 401) {
      persistDraft();
      location.reload();
    }
  } catch {
    // Unreachable: the reconnect loop keeps trying.
  } finally {
    checkingSession = false;
  }
}

const DRAFT_KEY = "awei-work-draft";
const VIEWED_KEY = "awei-work-viewed";

/** What this tab was showing before a reload. Terminal ids start over with the
 *  desktop app, so the directory has to match too. */
function viewedBeforeReload(live: readonly SessionInfo[]): number | null {
  try {
    const raw = sessionStorage.getItem(VIEWED_KEY);
    sessionStorage.removeItem(VIEWED_KEY);
    if (!raw) return null;
    const saved = JSON.parse(raw) as { leafId?: number; cwd?: string | null };
    return (
      live.find((s) => s.id === saved.leafId && s.cwd === saved.cwd)?.id ?? null
    );
  } catch {
    return null;
  }
}

function persistDraft() {
  try {
    const viewed = knownSessions.find((s) => s.id === lastAttachedId);
    if (viewed)
      sessionStorage.setItem(
        VIEWED_KEY,
        JSON.stringify({ leafId: viewed.id, cwd: viewed.cwd }),
      );
    if (composerLeafId !== null && inputEl.value)
      sessionStorage.setItem(
        DRAFT_KEY,
        JSON.stringify({
          leafId: composerLeafId,
          cwd: knownSessions.find((s) => s.id === composerLeafId)?.cwd ?? null,
          text: inputEl.value,
        }),
      );
    else sessionStorage.removeItem(DRAFT_KEY);
  } catch {
    // Storage can be unavailable in private browsing.
  }
}

function restoreDraft(leafId: number) {
  try {
    const raw = sessionStorage.getItem(DRAFT_KEY);
    if (!raw || inputEl.value) return;
    const saved = JSON.parse(raw) as {
      leafId?: number;
      cwd?: string | null;
      text?: string;
    };
    const cwd = knownSessions.find((s) => s.id === leafId)?.cwd ?? null;
    if (saved.leafId !== leafId || saved.cwd !== cwd || !saved.text) return;
    sessionStorage.removeItem(DRAFT_KEY);
    inputEl.value = saved.text;
    autoGrow();
  } catch {
    // A damaged draft is not worth failing the attach for.
  }
}

function setStatus(text: string, tone: "ok" | "err" | "warn" = "ok") {
  if (statusEl.textContent === text && statusEl.dataset.tone === tone) return;
  app.dataset.link = tone;
  statusEl.textContent = text;
  statusEl.dataset.tone = tone;
  paintMenuButton();
}

let toastTimer: number | null = null;
function toast(text: string) {
  if (toastTimer !== null) window.clearTimeout(toastTimer);
  toastEl.textContent = text;
  toastEl.hidden = false;
  toastTimer = window.setTimeout(() => {
    toastEl.hidden = true;
  }, 2500);
}

function send(obj: unknown) {
  if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
}

let workspaceRequestId = 0;
let workspaceRequest: {
  id: string;
  finish: (accepted: boolean, message?: string) => void;
} | null = null;

function sendWorkspaceAction(action: WorkspaceAction): Promise<string | null> {
  const socket = ws;
  if (socket?.readyState !== WebSocket.OPEN)
    return Promise.reject(new Error("桌面连接已断开"));
  if (workspaceRequest) return Promise.reject(new Error("上一项操作仍在进行"));
  return new Promise((resolve, reject) => {
    const id = String(++workspaceRequestId);
    const finish = (accepted: boolean, message?: string) => {
      if (workspaceRequest?.id !== id) return;
      workspaceRequest = null;
      window.clearTimeout(timer);
      if (accepted) resolve(message ?? null);
      else reject(new Error(message || "操作未完成，请检查桌面端"));
    };
    const timer = window.setTimeout(
      () => finish(false, "桌面端未确认，请检查当前状态"),
      125_000,
    );
    workspaceRequest = { id, finish };
    try {
      socket.send(JSON.stringify({ workspaceAction: { id, action } }));
    } catch {
      finish(false, "操作发送失败");
    }
  });
}

const mobileWorkspace = new MobileWorkspace(
  app,
  {
    open: menuButton,
    info: $("#sheet-info"),
    actions: $("#sheet-actions"),
    tools: $("#sheet-tools"),
  },
  {
    attach: attachTo,
    request: sendWorkspaceAction,
    selectedLeaf: () => pendingAttachId ?? attachedId ?? lastAttachedId,
    notice: toast,
    reload: reloadPage,
  },
);

let reloadWarnedAt = 0;
function reloadPage(): string | null {
  if (currentAttachments().length > 0 && Date.now() - reloadWarnedAt > 5000) {
    reloadWarnedAt = Date.now();
    return "未发送的图片会丢失，再点一次刷新";
  }
  location.reload();
  return null;
}

function connect() {
  const mySeq = ++wsSeq;
  const previous = ws;
  const socket = new WebSocket(wsUrl);
  let opened = false;
  ws = socket;
  connectStartedAt = Date.now();
  attachedId = null;
  pendingAttachId = null;
  seedPending = false;
  paintThinking();
  clearOpeningRetry();
  previous?.close();
  socket.binaryType = "arraybuffer";
  socket.onopen = () => {
    if (mySeq !== wsSeq || ws !== socket) return;
    opened = true;
    lastMessageAt = Date.now();
    setStatus("已连接");
    reconnectDelay = 1000;
  };
  socket.onmessage = (ev) => {
    if (mySeq !== wsSeq || ws !== socket) return;
    lastMessageAt = Date.now();
    if (typeof ev.data === "string") {
      let msg: unknown;
      try {
        msg = JSON.parse(ev.data);
      } catch {
        return;
      }
      handleText(msg);
      return;
    }
    const bytes = new Uint8Array(ev.data as ArrayBuffer);
    if (attachedId === null) return;
    if (bytes.length === 0) return;
    if (bytes[0] !== 0x30 /* '0' */) return;
    const payload = bytes.subarray(1);
    // The first output frame after attaching is the seed: the desktop
    // terminal's own buffer, serialized. See Conversation.writeSeed.
    if (seedPending) {
      seedPending = false;
      void conv.writeSeed(payload).catch(() => {
        if (mySeq !== wsSeq || ws !== socket) return;
        toast("终端画面同步失败，请重新连接");
        socket.close();
      });
      return;
    }
    try {
      conv.write(payload);
    } catch {
      toast("终端输出过快，正在重新同步画面");
      socket.close();
    }
  };
  socket.onclose = (event) => {
    if (mySeq !== wsSeq) return;
    connectionLost();
    if (!opened || event.code === 1008) void checkSession();
    scheduleReconnect();
  };
  socket.onerror = () => {
    if (mySeq !== wsSeq) return;
    socket.close();
  };
}

function connectionLost() {
  setStatus("已断开，正在重连", "err");
  finishSubmission(false, "连接中断，发送结果未确认，内容已保留");
  finishSchedule(false, "连接中断，定时任务结果未确认，内容已保留");
  workspaceRequest?.finish(false, "连接中断，操作结果未确认");
  rememberDraft();
  attachedId = null;
  pendingAttachId = null;
  clearOpeningRetry();
  clearStaleTranscript();
  paintThinking();
}

function reconnectNow() {
  if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
  reconnectTimer = null;
  reconnectDelay = 1000;
  connectionLost();
  connect();
}

const STALE_LINK_MS = 12_000;
const CONNECT_TIMEOUT_MS = 10_000;
const RESUME_PROBE_MS = 4_000;

/** A phone that slept or changed network can hold a socket that looks open and
 *  carries nothing. Each `list` is answered, so silence means it is dead. */
function checkLink() {
  if (document.hidden) return;
  const state = ws?.readyState;
  if (state === WebSocket.OPEN) {
    if (Date.now() - lastMessageAt > STALE_LINK_MS) reconnectNow();
    else send({ list: true });
  } else if (
    state === WebSocket.CONNECTING &&
    Date.now() - connectStartedAt > CONNECT_TIMEOUT_MS
  )
    reconnectNow();
}

function resumeLink() {
  if (document.hidden) return;
  if (ws?.readyState !== WebSocket.OPEN) {
    if (
      ws?.readyState !== WebSocket.CONNECTING ||
      Date.now() - connectStartedAt > RESUME_PROBE_MS
    )
      reconnectNow();
    return;
  }
  const socket = ws;
  const since = Date.now();
  lastMessageAt = since;
  send({ list: true });
  window.setTimeout(() => {
    if (document.hidden || ws !== socket) return;
    if (lastMessageAt <= since) reconnectNow();
  }, RESUME_PROBE_MS);
}

function handleText(raw: unknown) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return;
  const msg = raw as ServerMsg;
  switch (msg.type) {
    case "workspace":
      if ("data" in raw && isWorkspaceData(raw.data))
        mobileWorkspace.receive(raw.data);
      break;
    case "workspaceAck":
      if (workspaceRequest && msg.requestId === workspaceRequest.id) {
        workspaceRequest.finish(msg.accepted === true, msg.message);
      }
      break;
    case "scheduleAck":
      if (msg.requestId === pendingSchedule?.id)
        finishSchedule(msg.accepted === true, msg.message);
      break;
    case "agent":
      if (attachedId === null || pendingAttachId !== null) break;
      conv.setAgent(typeof msg.agent === "string" ? msg.agent : null);
      if (!msg.agent) {
        awaitRecord(false);
        transcript = null;
        awaitingTranscript = [];
        lastSeen.clear();
      }
      render();
      break;
    case "writeAck":
      if (msg.requestId === pendingSubmission?.id)
        finishSubmission(msg.accepted === true, msg.message);
      break;
    case "transcriptClear":
      if (attachedId === null || pendingAttachId !== null) break;
      awaitRecord(false);
      clearStaleTranscript();
      transcript = null;
      awaitingTranscript = [];
      render();
      break;
    case "sessions": {
      if (!isSessionsMsg(raw)) break;
      const sessions = raw.sessions;
      knownSessions = sessions;
      mobileWorkspace.receiveSessions(sessions);
      paintTitle();
      const live = sessions.filter((s) => s.live);
      if (pendingAttachId !== null) {
        // Only while the desktop is still opening it. Attaching again during
        // an ordinary attach would replay the seed twice.
        if (
          openingTimer !== null &&
          live.some((s) => s.id === pendingAttachId)
        ) {
          clearOpeningRetry();
          send({ attach: pendingAttachId });
        }
        emptyHint.hidden = true;
        break;
      }
      if (attachedId !== null) {
        emptyHint.hidden = true;
        break;
      }
      const target = reattachTarget(live);
      if (target !== null) attachTo(target);
      emptyHint.hidden = target !== null || conv.turns.length > 0;
      break;
    }
    case "opening":
      if (typeof msg.id === "number") scheduleOpeningRetry(msg.id);
      break;
    case "attached":
      if (
        typeof msg.id !== "number" ||
        (pendingAttachId !== null && msg.id !== pendingAttachId) ||
        (pendingAttachId === null && msg.id !== attachedId)
      )
        break;
      clearOpeningRetry();
      openingRetries = 0;
      pendingAttachId = null;
      attachedId = msg.id;
      lastAttachedId = msg.id;
      exitedLeafId = null;
      restoreDraft(msg.id);
      clearStaleTranscript();
      if (transcript && !msg.agent) {
        transcript = null;
        awaitingTranscript = [];
      } else if (transcript) {
        staleTranscriptTimer = window.setTimeout(() => {
          staleTranscriptTimer = null;
          transcript = null;
          awaitingTranscript = [];
          render();
        }, 5_000);
      }
      if (composerLeafId === null) {
        composerLeafId = msg.id;
        paintAttachments();
      }
      mobileWorkspace.syncSelection();
      awaitRecord(typeof msg.agent === "string" && transcript === null);
      conv.setAgent(typeof msg.agent === "string" ? msg.agent : null);
      // Parse at the grid the stream is actually laid out against (the
      // owner's), not the phone's preference: the server reports it before
      // the seed, and any other grid makes the TUI layout parse wrong.
      conv.setGrid(
        typeof msg.cols === "number" ? msg.cols : PARSE_FALLBACK_GRID.cols,
        typeof msg.rows === "number" ? msg.rows : PARSE_FALLBACK_GRID.rows,
      );
      // A seed carries its own buffer mode (it re-enters the alternate screen
      // itself), so forcing one here would land the desktop's scrollback in
      // the wrong buffer. `alt` is only for the case where no seed came back
      // and the phone has nothing but the live stream to go on.
      seedPending = msg.seed === true;
      if (!seedPending) conv.setAltScreen(msg.alt === true);
      emptyHint.hidden = true;
      setStatus("已连接");
      send({ list: true });
      break;
    case "transcript": {
      if (attachedId === null || pendingAttachId !== null) break;
      if (!isTranscriptMsg(raw)) break;
      const next = raw;
      awaitRecord(false);
      clearStaleTranscript();
      const sessionChanged =
        transcript !== null && transcript.session_id !== next.session_id;
      transcript = next;
      conv.setAgent(next.source);
      awaitingTranscript = sessionChanged
        ? []
        : settleAwaiting(next, awaitingTranscript);
      if (sessionChanged) setPinned(true);
      render();
      // A running turn's elapsed time has to advance between polls.
      startWorkingTicker();
      break;
    }
    case "schedules": {
      if (!isSchedulesMsg(raw)) break;
      const next = raw.jobs;
      schedules = next;
      if (schedEl.hidden === false) paintSchedules();
      break;
    }
    case "resized":
      if (attachedId === null || pendingAttachId !== null) break;
      // The grid changed because one end claimed the session. Every viewer
      // parses at the same grid (the byte stream is laid out against it), so
      // follow the owner. The phone never fights for a grid of its own.
      if (typeof msg.cols === "number" && typeof msg.rows === "number") {
        conv.setGrid(msg.cols, msg.rows);
      }
      break;
    case "exit":
      if (attachedId !== msg.id && pendingAttachId !== msg.id) break;
      awaitRecord(false);
      finishSubmission(false, "终端已退出，内容已保留");
      finishSchedule(false, "终端已退出，定时任务结果未确认，内容已保留");
      // The agent went with the shell; its transcript is no longer what this
      // session shows.
      if (attachedId === msg.id) {
        transcript = null;
        awaitingTranscript = [];
      }
      toast("终端已退出，可点左下角的按钮重新选择项目");
      conv.note(
        msg.code === 0 ? "终端已退出" : `终端已退出，退出码 ${msg.code}`,
      );
      if (attachedId === msg.id) attachedId = null;
      if (pendingAttachId === msg.id) pendingAttachId = null;
      exitedLeafId = msg.id ?? null;
      setStatus("终端已退出", "warn");
      paintThinking();
      mobileWorkspace.syncSelection();
      break;
    case "error":
      toast(serverMessage(msg.message) || "操作失败，请重试");
      if (
        msg.message === "session already exited" &&
        pendingAttachId !== null
      ) {
        exitedLeafId = pendingAttachId;
        pendingAttachId = null;
        clearOpeningRetry();
        setStatus("终端已退出", "warn");
      }
      if (msg.message === "output too fast, resubscribe") {
        finishSubmission(false, "连接过载，发送结果未确认，内容已保留");
        finishSchedule(false, "连接过载，定时任务结果未确认，内容已保留");
        clearOpeningRetry();
        attachedId = null;
        pendingAttachId = null;
        paintThinking();
        scheduleReconnect();
      }
      break;
  }
}

function scheduleReconnect() {
  if (reconnectTimer !== null) return;
  reconnectTimer = window.setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelay);
  reconnectDelay = Math.min(reconnectDelay * 2, 15000);
}

/** Which terminal to open without being asked: the one this page was on, or
 *  the desktop's current one as long as nothing typed here is waiting for a
 *  terminal that is gone. */
function reattachTarget(live: readonly SessionInfo[]): number | null {
  const previous = exitedLeafId ?? lastAttachedId;
  if (previous !== null && live.some((s) => s.id === previous)) return previous;
  if (exitedLeafId !== null) return null;
  if (
    lastAttachedId !== null &&
    (inputEl.value.trim() !== "" || currentAttachments().length > 0)
  ) {
    setStatus("原终端已关闭，请重新选择", "warn");
    return null;
  }
  const viewed = lastAttachedId === null ? viewedBeforeReload(live) : null;
  return viewed ?? (live.find((s) => s.active) ?? live[0])?.id ?? null;
}

const OPENING_POLL_MS = 1000;
const OPENING_MAX_POLLS = 25;
let openingRetries = 0;
let openingTimer: number | null = null;
function clearOpeningRetry() {
  if (openingTimer !== null) window.clearTimeout(openingTimer);
  openingTimer = null;
}
function scheduleOpeningRetry(id: number) {
  if (pendingAttachId !== id || openingTimer !== null) return;
  if (openingRetries >= OPENING_MAX_POLLS) {
    openingRetries = 0;
    pendingAttachId = null;
    exitedLeafId = id;
    setStatus("无法打开终端", "err");
    toast("终端未能启动，请在桌面检查后重试");
    return;
  }
  openingRetries++;
  setStatus("正在打开终端…", "warn");
  openingTimer = window.setTimeout(() => {
    openingTimer = null;
    if (pendingAttachId !== id) return;
    // Each attach asks the desktop to activate the tab, so mostly just poll.
    if (openingRetries % 8 === 0) send({ attach: id });
    else {
      send({ list: true });
      scheduleOpeningRetry(id);
    }
  }, OPENING_POLL_MS);
}

function rememberDraft() {
  if (composerLeafId === null) return;
  if (inputEl.value) projectDrafts.set(composerLeafId, inputEl.value);
  else projectDrafts.delete(composerLeafId);
}

function attachTo(id: number): boolean {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  if (attachedId === id && lastAttachedId === id) {
    send({ list: true });
    return true;
  }
  finishSubmission(false, "已切换终端，原消息结果未确认，内容已保留");
  finishSchedule(false, "已切换终端，定时任务结果未确认，内容已保留");
  if (id !== composerLeafId) {
    rememberDraft();
    composerLeafId = id;
    inputEl.value = projectDrafts.get(id) ?? "";
    autoGrow();
    paintAttachments();
  }
  if (pendingAttachId !== id) {
    clearOpeningRetry();
    openingRetries = 0;
  }
  pendingAttachId = id;
  emptyHint.hidden = true;
  seedPending = false;
  awaitRecord(false);
  clearStaleTranscript();
  // Coming back to the same terminal keeps the conversation and the reading
  // position on screen until the server's copy replaces it.
  if (id !== lastAttachedId || exitedLeafId === id) {
    transcript = null;
    awaitingTranscript = [];
    setPinned(true);
  }
  lastSeen.clear();
  // The server seeds from a different terminal's buffer: start the
  // conversation over rather than splicing it onto the old one.
  conv.reset();
  attachedId = null;
  mobileWorkspace.syncSelection();
  // No grid preference: the PTY stays exactly as the desktop has it, so the
  // program is laid out at the screen the desktop is showing and typing from
  // the phone never reflows it. Omitting cols/rows is what tells the server
  // this viewer will not claim the size.
  send({ attach: id });
  return true;
}

// ── Image attachments ────────────────────────────────────────────────────
const DIRECT_IMAGE_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
  "image/bmp",
  "image/avif",
]);
const EXT_TO_IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  avif: "image/avif",
};
const SAFE_IMAGE_PATH = /^[A-Za-z0-9_@%+=:,./\\-]+$/;

function quoteImagePath(path: string): string {
  return SAFE_IMAGE_PATH.test(path) ? path : JSON.stringify(path);
}

function composeSubmitText(draftText: string, imagePaths: string[]): string {
  if (imagePaths.length === 0) return draftText;
  const prefix = imagePaths.map(quoteImagePath).join(" ");
  return draftText.trim() === "" ? prefix : `${prefix} ${draftText}`;
}

function currentAttachments(): ImageAttachment[] {
  if (composerLeafId === null) return [];
  return projectAttachments.get(composerLeafId) ?? [];
}

function paintAttachments() {
  const leafId = composerLeafId;
  const list = leafId === null ? [] : (projectAttachments.get(leafId) ?? []);
  attachmentsEl.hidden = list.length === 0;
  paintSendButton();
  if (list.length === 0 || leafId === null) {
    attachmentsEl.replaceChildren();
    return;
  }
  patchChildren(
    attachmentsEl,
    list.map((att) => {
      const chip = document.createElement("div");
      chip.className = att.uploading ? "attach-chip uploading" : "attach-chip";
      chip.dataset.key = att.id;

      const img = document.createElement("img");
      img.className = "attach-thumb";
      img.src = att.previewUrl;
      img.alt = att.name || "已上传图片";
      chip.appendChild(img);

      if (att.uploading) {
        const busy = document.createElement("span");
        busy.className = "attach-busy";
        busy.setAttribute("aria-label", "上传中");
        chip.appendChild(busy);
      }

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "attach-remove";
      remove.dataset.key = att.id;
      remove.textContent = "✕";
      remove.setAttribute("aria-label", "移除图片");
      remove.addEventListener("pointerdown", keepInputFocus);
      remove.addEventListener("mousedown", keepInputFocus);
      remove.addEventListener("click", () => removeAttachment(leafId, att.id));
      chip.appendChild(remove);
      return chip;
    }),
  );
  if (pinnedToBottom && !touching) scrollToBottom();
}

function removeAttachment(leafId: number, id: string) {
  removeAttachments(leafId, [id]);
}

function removeAttachments(leafId: number, ids: readonly string[]) {
  const list = projectAttachments.get(leafId);
  if (!list || ids.length === 0) return;
  const drop = new Set(ids);
  const kept: ImageAttachment[] = [];
  for (const item of list) {
    if (drop.has(item.id)) {
      URL.revokeObjectURL(item.previewUrl);
    } else {
      kept.push(item);
    }
  }
  if (kept.length === 0) projectAttachments.delete(leafId);
  else projectAttachments.set(leafId, kept);
  if (composerLeafId === leafId) paintAttachments();
}

function resolveDirectImageMime(file: File): string | null {
  const raw = (file.type || "").split(";")[0].trim().toLowerCase();
  if (raw === "image/jpg") return "image/jpeg";
  if (DIRECT_IMAGE_MIMES.has(raw)) return raw;
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  return EXT_TO_IMAGE_MIME[ext] ?? null;
}

async function transcodeImageToJpeg(file: File): Promise<Blob> {
  let width = 0;
  let height = 0;
  let draw: (ctx: CanvasRenderingContext2D, w: number, h: number) => void;
  let release = () => {};

  if (typeof createImageBitmap === "function") {
    const bitmap = await createImageBitmap(file);
    width = bitmap.width;
    height = bitmap.height;
    draw = (ctx, w, h) => ctx.drawImage(bitmap, 0, 0, w, h);
    release = () => bitmap.close();
  } else {
    const url = URL.createObjectURL(file);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("decode failed"));
        el.src = url;
      });
      width = img.naturalWidth;
      height = img.naturalHeight;
      draw = (ctx, w, h) => ctx.drawImage(img, 0, 0, w, h);
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  try {
    if (width <= 0 || height <= 0) throw new Error("empty image");
    const maxEdge = 2048;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas unavailable");
    draw(ctx, targetW, targetH);
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/jpeg", 0.9),
    );
    if (!blob) throw new Error("encode failed");
    return blob;
  } finally {
    release();
  }
}

async function prepareImageUpload(
  file: File,
): Promise<{ blob: Blob; mime: string }> {
  const directMime = resolveDirectImageMime(file);
  if (directMime && file.size <= MAX_IMAGE_BYTES) {
    return { blob: file, mime: directMime };
  }
  try {
    const blob = await transcodeImageToJpeg(file);
    return { blob, mime: "image/jpeg" };
  } catch {
    if (!directMime) throw new Error("暂不支持该图片格式");
    throw new Error("图片超过 32 MB 上限");
  }
}

function formatUploadError(status: number, serverError?: string): string {
  if (status === 401) return "登录已过期，请刷新页面重新登录";
  if (status === 413) return "图片超过 32 MB 上限";
  if (status === 415) return "暂不支持该图片格式";
  if (status === 429) return "同时上传的图片过多，请稍后重试";
  if (status === 408) return "图片上传超时，请检查网络后重试";
  if (serverError === "empty image") return "图片内容为空";
  return "图片上传失败，请重试";
}

/** Under the server's own limit, so a second phone still gets a slot. */
const MAX_PARALLEL_UPLOADS = 2;
let activeUploads = 0;
const uploadQueue: Array<() => Promise<void>> = [];

function pumpUploads() {
  while (activeUploads < MAX_PARALLEL_UPLOADS) {
    const next = uploadQueue.shift();
    if (!next) return;
    activeUploads++;
    void next().finally(() => {
      activeUploads--;
      pumpUploads();
    });
  }
}

async function uploadSingleImage(
  leafId: number,
  att: ImageAttachment,
  file: File,
) {
  const wanted = () =>
    projectAttachments.get(leafId)?.some((item) => item.id === att.id);
  if (!wanted()) return;
  try {
    const { blob, mime } = await prepareImageUpload(file);
    if (!wanted()) return;
    if (blob.size === 0) throw new Error("图片内容为空");
    if (blob.size > MAX_IMAGE_BYTES) throw new Error("图片超过 32 MB 上限");
    const res = await fetch("/upload", {
      method: "POST",
      body: blob,
      headers: {
        "Content-Type": mime,
        "X-Image-Mime": mime,
      },
      credentials: "same-origin",
    }).catch(() => {
      throw new Error("网络中断，图片未上传，请重试");
    });
    if (res.status === 401) void checkSession();
    let payload: { path?: string; error?: string } = {};
    try {
      payload = (await res.json()) as { path?: string; error?: string };
    } catch {
      // Non-JSON response body
    }
    if (!res.ok || typeof payload.path !== "string" || !payload.path) {
      throw new Error(formatUploadError(res.status, payload.error));
    }
    const list = projectAttachments.get(leafId);
    const current = list?.find((item) => item.id === att.id);
    if (!current) return;
    current.path = payload.path;
    current.uploading = false;
    if (composerLeafId === leafId) paintAttachments();
  } catch (err) {
    if (!wanted()) return;
    removeAttachment(leafId, att.id);
    const msg =
      err instanceof Error && err.message ? err.message : "图片上传失败";
    toast(msg);
  }
}

function uploadImageFiles(files: readonly File[]) {
  if (files.length === 0) return;
  const leafId = composerLeafId ?? attachedId;
  if (leafId === null) {
    toast("请先连接终端后再上传图片");
    return;
  }
  const existing = projectAttachments.get(leafId) ?? [];
  const remaining = MAX_ATTACHMENTS - existing.length;
  if (remaining <= 0) {
    toast(`单次最多附加 ${MAX_ATTACHMENTS} 张图片`);
    return;
  }
  const accepted = files.slice(0, remaining);
  if (files.length > remaining) {
    toast(`单次最多附加 ${MAX_ATTACHMENTS} 张图片，已选取前 ${remaining} 张`);
  }
  const nextList = [...existing];
  const created: Array<{ att: ImageAttachment; file: File }> = [];
  for (const file of accepted) {
    const att: ImageAttachment = {
      id: `img-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      name: file.name || "image",
      previewUrl: URL.createObjectURL(file),
      path: null,
      uploading: true,
    };
    nextList.push(att);
    created.push({ att, file });
  }
  projectAttachments.set(leafId, nextList);
  if (composerLeafId === leafId) paintAttachments();
  for (const { att, file } of created) {
    uploadQueue.push(() => uploadSingleImage(leafId, att, file));
  }
  pumpUploads();
}

// ── Input ────────────────────────────────────────────────────────────────
/** Write raw bytes to the attached PTY (binary '0' + payload). */
function writePty(data: string) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  if (attachedId === null) {
    toast("没有已连接的终端");
    return false;
  }
  const bytes = new TextEncoder().encode(data);
  const frame = new Uint8Array(1 + bytes.length);
  frame[0] = 0x30;
  frame.set(bytes, 1);
  try {
    ws.send(frame);
    return true;
  } catch {
    toast("发送失败，请检查连接后重试");
    return false;
  }
}

function submit() {
  if (pendingSubmission !== null) return;
  const attachments = currentAttachments();
  if (attachments.some((item) => item.uploading)) {
    toast("图片仍在上传，请稍候");
    return;
  }
  const readyAttachments = attachments.filter(
    (item): item is ImageAttachment & { path: string } => item.path !== null,
  );
  const draftText = inputEl.value;
  // An empty Enter is not an empty message. It accepts a default, confirms
  // a prompt, steps past a pager. Send the newline on its own and record
  // nothing - there is nothing anyone said.
  if (draftText.trim() === "" && readyAttachments.length === 0) {
    writePty("\r");
    followToBottom();
    return;
  }
  if (!ws || ws.readyState !== WebSocket.OPEN || attachedId === null) {
    toast("没有已连接的终端，内容已保留");
    return;
  }
  const text = composeSubmitText(
    draftText,
    readyAttachments.map((item) => item.path),
  );
  if (new TextEncoder().encode(text).length > 64 * 1024) {
    toast("消息超过 64 KB，请缩短后发送");
    return;
  }
  const waiting = transcript
    ? awaitingTranscript.map((item) => item.text)
    : conv.pending;
  if (
    waiting.length >= 64 ||
    waiting.reduce((sum, message) => sum + message.length, text.length) >
      2 * 1024 * 1024
  ) {
    toast("未确认的对话记录过多，请等待记录刷新，当前输入已保留");
    return;
  }
  const previous = uncertainSubmissions.get(attachedId);
  const id =
    previous?.leafId === attachedId && previous.text === text
      ? previous.id
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  pendingSubmission = {
    id,
    text,
    draftText,
    attachmentIds: readyAttachments.map((item) => item.id),
    leafId: attachedId,
    afterId: transcript ? lastUserId(transcript) : null,
  };
  paintSendButton();
  submissionTimer = window.setTimeout(
    () => finishSubmission(false, "发送结果未确认，内容已保留，请先检查终端"),
    15_000,
  );
  try {
    ws.send(JSON.stringify({ submit: { id, text, leafId: attachedId } }));
  } catch {
    finishSubmission(false, "发送失败，内容已保留");
  }
}

/** Grow the composer with its content, up to a few lines. */
function autoGrow() {
  inputEl.style.height = "auto";
  const border = inputEl.offsetHeight - inputEl.clientHeight;
  inputEl.style.height = `${Math.min(inputEl.scrollHeight + border, 120)}px`;
  paintSendButton();
}

inputEl.addEventListener("input", autoGrow);
// Keep the focus where it is, so the keyboard neither opens nor closes.
suggestButton.addEventListener("pointerdown", (event) =>
  event.preventDefault(),
);
suggestButton.addEventListener("mousedown", (event) => event.preventDefault());
suggestButton.addEventListener("click", () => {
  const suggestion = currentSuggestion();
  if (suggestion === null) return;
  inputEl.value = suggestion;
  autoGrow();
});
inputEl.addEventListener("paste", (event) => {
  const items = event.clipboardData?.items;
  if (!items) return;
  const images: File[] = [];
  for (const item of Array.from(items)) {
    if (item.kind !== "file" || !item.type.startsWith("image/")) continue;
    const file = item.getAsFile();
    if (file) images.push(file);
  }
  if (images.length === 0) return;
  event.preventDefault();
  uploadImageFiles(images);
});
imageButton.addEventListener("click", () => {
  if ((composerLeafId ?? attachedId) === null) {
    toast("请先连接终端后再上传图片");
    return;
  }
  if (currentAttachments().length >= MAX_ATTACHMENTS) {
    toast(`单次最多附加 ${MAX_ATTACHMENTS} 张图片`);
    return;
  }
  mobileWorkspace.close();
  imageInputEl.click();
});
imageInputEl.addEventListener("change", () => {
  const files = Array.from(imageInputEl.files ?? []);
  imageInputEl.value = "";
  uploadImageFiles(files);
});
inputEl.addEventListener("keydown", (e) => {
  if (
    e.key === "Enter" &&
    (e.ctrlKey || e.metaKey) &&
    !e.isComposing &&
    e.keyCode !== 229
  ) {
    e.preventDefault();
    submit();
  }
});

$("#btn-sched").addEventListener("click", () =>
  setSchedOpen(schedEl.hidden !== false),
);
$("#sched-go").addEventListener("click", () => {
  if (pendingSchedule) return;
  if (!ws || ws.readyState !== WebSocket.OPEN || attachedId === null) {
    toast("没有已连接的终端，内容已保留");
    return;
  }
  const command = inputEl.value.trim();
  if (command === "") {
    toast("先输入要执行的命令");
    inputEl.focus();
    return;
  }
  const hours = Number(schedHoursEl.value) || 0;
  const minutes = Number(schedMinsEl.value) || 0;
  const delaySeconds = hours * 3600 + minutes * 60;
  if (
    !Number.isInteger(hours) ||
    hours < 0 ||
    hours > 48 ||
    !Number.isInteger(minutes) ||
    minutes < 0 ||
    minutes > 59 ||
    delaySeconds <= 0
  ) {
    toast("小时应为 0 至 48，分钟应为 0 至 59，且延时不能为零");
    return;
  }
  const id = `schedule-${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
  pendingSchedule = { id, text: inputEl.value, leafId: attachedId };
  $("#sched-go").setAttribute("disabled", "");
  scheduleTimer = window.setTimeout(() => finishSchedule(false), 15_000);
  try {
    ws.send(JSON.stringify({ scheduleAdd: { id, command, delaySeconds } }));
  } catch {
    finishSchedule(false, "定时任务发送失败，内容已保留");
  }
});

const keepInputFocus = (event: Event) => event.preventDefault();
toBottomEl.addEventListener("pointerdown", keepInputFocus);
toBottomEl.addEventListener("mousedown", keepInputFocus);
toBottomEl.addEventListener("click", followToBottom);

// Keep #input focused while tapping Send so the soft keyboard does not close
// mid-tap and move #btn-send out from under the finger before click fires.
sendButton.addEventListener("pointerdown", keepInputFocus);
sendButton.addEventListener("mousedown", keepInputFocus);
let sendTouch: {
  id: number;
  x: number;
  y: number;
  action: string | undefined;
} | null = null;
let lastTouchSubmitAt = 0;
sendButton.addEventListener(
  "touchstart",
  (event) => {
    if (sendButton.disabled || event.changedTouches.length === 0) return;
    const touch = event.changedTouches[0];
    sendTouch = {
      id: touch.identifier,
      x: touch.clientX,
      y: touch.clientY,
      action: sendButton.dataset.action,
    };
  },
  { passive: true },
);
sendButton.addEventListener("touchcancel", () => {
  sendTouch = null;
});
sendButton.addEventListener(
  "touchend",
  (event) => {
    const start = sendTouch;
    sendTouch = null;
    if (!start || sendButton.disabled) return;
    const touch = Array.from(event.changedTouches).find(
      (item) => item.identifier === start.id,
    );
    if (!touch) return;
    const moved = Math.hypot(touch.clientX - start.x, touch.clientY - start.y);
    // Compare with where the finger landed, never with where the button is now:
    // the keyboard can move the composer mid-tap and the tap still counts.
    if (moved > 44) return;
    event.preventDefault();
    lastTouchSubmitAt = performance.now();
    pressSend(start.action);
  },
  { passive: false },
);
sendButton.addEventListener("click", () => {
  if (performance.now() - lastTouchSubmitAt < 500) return;
  pressSend(sendButton.dataset.action);
});

// Installed, the page opens without the browser's address bar.
type InstallPrompt = Event & { prompt: () => Promise<unknown> };
const installButton = $("#btn-install") as HTMLButtonElement;
const standalone =
  matchMedia("(display-mode: standalone)").matches ||
  (navigator as { standalone?: boolean }).standalone === true;
let installPrompt: InstallPrompt | null = null;
installButton.hidden = standalone;
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event as InstallPrompt;
});
window.addEventListener("appinstalled", () => {
  installButton.hidden = true;
});
installButton.addEventListener("click", () => {
  if (!installPrompt) {
    toast("请在浏览器菜单中选择「添加到主屏幕」");
    return;
  }
  void installPrompt.prompt();
  installPrompt = null;
});

// Control keys: the things a shell needs that a soft keyboard has no key for.
for (const btn of document.querySelectorAll<HTMLButtonElement>(".key-btn")) {
  if (!btn.dataset.ctrl && !btn.dataset.seq) continue;
  btn.addEventListener("pointerdown", keepInputFocus);
  btn.addEventListener("mousedown", keepInputFocus);
  btn.addEventListener("click", () => {
    // In the sheet a key is one shot: get out of the way of its effect.
    mobileWorkspace.close();
    const ctrl = btn.dataset.ctrl;
    const seq = btn.dataset.seq;
    if (ctrl) {
      writePty(String.fromCharCode(Number(ctrl)));
    } else if (seq === "up") {
      writePty("\x1b[A");
    } else if (seq === "down") {
      writePty("\x1b[B");
    } else if (seq === "shift-tab") {
      // CSI Z, "cursor backward tabulation". Both agents use it to cycle
      // modes, which a phone cannot reach any other way.
      writePty("\x1b[Z");
    }
  });
}

const pinButton = document.createElement("button");
pinButton.type = "button";
pinButton.className = "sheet-action";
pinButton.textContent = "固定按键";
pinButton.setAttribute("aria-pressed", "false");
$("#sheet-tools").append(pinButton);
pinButton.addEventListener("click", () => {
  const pin = pinnedKeysEl.hidden;
  if (pin) pinnedKeysEl.append(keyrowEl);
  else $("#sheet-tools").after(keyrowEl);
  pinnedKeysEl.hidden = !pin;
  pinButton.setAttribute("aria-pressed", String(pin));
  mobileWorkspace.close();
  if (pinnedToBottom) scrollToBottom();
});

// Keep the session list fresh while visible: the desktop opens and closes
// terminals without the phone being told.
window.setInterval(checkLink, 5000);
document.addEventListener("visibilitychange", resumeLink);
window.addEventListener("online", resumeLink);
window.addEventListener("pageshow", (event) => {
  if (event.persisted) resumeLink();
});
window.addEventListener("pagehide", persistDraft);

// ── Boot ─────────────────────────────────────────────────────────────────
connect();
