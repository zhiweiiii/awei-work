import type { SessionInfo } from "@/web/protocol";
import "@/web/workspace.css";
import {
  GATEWAY_AGENTS,
  type GatewayAgent,
  QUOTA_GLYPHS,
  type QuotaHint,
  type WorkspaceAction,
  type WorkspaceData,
  type WorkspaceProject,
  type WorkspaceSnapshot,
  type WorkspaceUsageCard,
} from "@/web/workspaceProtocol";

type Panel = "projects" | "usage" | "gateway" | "files";
type FileEntry = {
  name: string;
  path: string;
  dir: boolean;
  size: number;
  modified: number;
};
type Folder = {
  path: string;
  parent: string | null;
  entries: FileEntry[];
  truncated: boolean;
};
type Options = {
  attach: (leafId: number) => boolean;
  request: (action: WorkspaceAction) => Promise<string | null>;
  selectedLeaf: () => number | null;
  notice: (message: string) => void;
  /** Reloads the page, or says what would be lost and waits for a second tap. */
  reload: () => string | null;
};

function html<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className = "",
  text = "",
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

function button(
  text: string,
  action: () => void,
  className = "workspace-button",
) {
  const node = html("button", className, text);
  node.type = "button";
  node.addEventListener("click", action);
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";

function quotaTone(percent: number | null) {
  return percent === null
    ? "unknown"
    : percent >= 90
      ? "high"
      : percent >= 75
        ? "warn"
        : "normal";
}

function quotaGlyph(card: WorkspaceUsageCard, compact = false) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 96 76");
  svg.setAttribute("aria-hidden", "true");
  svg.classList.add(compact ? "quota-mini" : "quota-glyph");
  const mask = document.createElementNS(SVG_NS, "mask");
  const maskId = `quota-${++nextMask}`;
  mask.id = maskId;
  mask.setAttribute("maskUnits", "userSpaceOnUse");
  mask.setAttribute("x", "0");
  mask.setAttribute("y", "0");
  mask.setAttribute("width", "96");
  mask.setAttribute("height", "76");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", QUOTA_GLYPHS[card.letter]);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "white");
  path.setAttribute("stroke-width", "12");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  mask.append(path);
  svg.append(mask);
  const halves = document.createElementNS(SVG_NS, "g");
  halves.setAttribute("mask", `url(#${maskId})`);
  svg.append(halves);
  const stacked = card.letter === "C";
  for (const [index, quota] of [card.short, card.week].entries()) {
    const x = stacked ? 16 : 16 + index * 33;
    const y = stacked ? 6 + index * 33 : 6;
    const width = stacked ? 64 : 31;
    const height = stacked ? 31 : 64;
    const percent = Math.min(100, Math.max(0, quota.percent ?? 0)) / 100;
    for (const filled of [false, true]) {
      const rect = document.createElementNS(SVG_NS, "rect");
      rect.setAttribute("x", String(x));
      rect.setAttribute(
        "y",
        String(y + (filled && !stacked ? height * (1 - percent) : 0)),
      );
      rect.setAttribute(
        "width",
        String(filled && stacked ? width * percent : width),
      );
      rect.setAttribute(
        "height",
        String(filled && !stacked ? height * percent : height),
      );
      rect.setAttribute(
        "class",
        filled ? `quota-fill ${quotaTone(quota.percent)}` : "quota-track",
      );
      halves.append(rect);
    }
    if (!compact) {
      const value = document.createElementNS(SVG_NS, "text");
      value.setAttribute("x", String(stacked ? 49 : 30 + index * 36));
      value.setAttribute(
        "y",
        String(stacked ? 25 + index * 26 : card.letter === "A" ? 51 : 38),
      );
      value.setAttribute("text-anchor", "middle");
      value.setAttribute("dominant-baseline", "central");
      value.textContent = quota.percent === null ? "–" : `${quota.percent}%`;
      svg.append(value);
    }
  }
  return svg;
}

let nextMask = 0;

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value.toFixed(value < 10 ? 1 : 0)} ${units[unit]}`;
}

function formatTime(at: number): string {
  return at === 0
    ? ""
    : new Date(at).toLocaleString("zh-CN", {
        month: "numeric",
        day: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      });
}

function quotaClock(label: string, quota: QuotaHint) {
  const clock = html("span", "quota-clock", label);
  const value = html("strong", "", quota.reset ?? "–");
  clock.append(value);
  clock.setAttribute(
    "aria-label",
    `${label} ${quota.percent === null ? "暂无用量" : `${quota.percent}%`} · 重置 ${quota.reset ?? "暂无时间"}`,
  );
  return clock;
}

export class MobileWorkspace {
  private readonly dialog = html("dialog", "workspace-sheet");
  private readonly title = html("h2", "workspace-title");
  private readonly body = html("div", "workspace-body");
  private readonly feedback = html("p", "workspace-feedback");
  private readonly usageButton: HTMLButtonElement;
  private readonly gatewayButton: HTMLButtonElement;
  private data: WorkspaceData = {
    workspace: null,
    usage: [],
    usageBusy: false,
  };
  private sessions: SessionInfo[] = [];
  private panel: Panel = "projects";
  private projectTitle = "awei-work";
  /** Folded groups and the project whose actions are open: kept here because
   *  every update from the desktop redraws the list. */
  private readonly folded = new Set<string>();
  private expanded: number | null = null;
  private agent: GatewayAgent = "claude";
  private scope: "project" | "global" = "project";
  private gatewaySelection: string | null = null;
  private gatewayContext = "";
  private busy = false;
  private folder: Folder | null = null;
  private folderLeaf: number | null = null;
  private folderRequest = 0;
  private newestFirst = false;
  private snapshotKey = "";
  private usageKey = "";
  private readonly back: HTMLButtonElement;

  constructor(
    app: HTMLElement,
    private readonly slots: {
      open: HTMLButtonElement;
      info: HTMLElement;
      actions: HTMLElement;
      tools: HTMLElement;
    },
    private readonly options: Options,
  ) {
    this.dialog.setAttribute("aria-labelledby", "mobile-workspace-title");
    this.title.id = "mobile-workspace-title";
    this.usageButton = button("用量", () => this.open("usage"), "sheet-action");
    this.usageButton.setAttribute("aria-label", "模型用量");
    this.usageButton.hidden = true;
    this.gatewayButton = button(
      "网关",
      () => this.open("gateway"),
      "sheet-action",
    );
    slots.tools.append(
      button("下载文件", () => this.openFiles(), "sheet-action"),
      this.usageButton,
      this.gatewayButton,
    );
    this.back = button("返回", () => this.open("projects"), "workspace-tool");
    const close = button("关闭", () => this.dialog.close(), "workspace-tool");
    const reload = button(
      "刷新",
      () => {
        const warning = this.options.reload();
        if (warning) this.showFeedback(warning, true);
      },
      "workspace-tool",
    );
    reload.setAttribute("aria-label", "刷新页面");
    const head = html("header", "workspace-sheet-head");
    head.append(this.back, this.title, reload, close);
    this.feedback.hidden = true;
    this.feedback.setAttribute("role", "status");
    this.dialog.append(
      head,
      slots.info,
      this.feedback,
      this.body,
      slots.actions,
    );
    app.append(this.dialog);
    slots.open.addEventListener("click", () => this.open("projects"));
    this.dialog.addEventListener("click", (event) => {
      if (event.target !== this.dialog) return;
      const box = this.dialog.getBoundingClientRect();
      if (event.clientY < box.top) this.dialog.close();
    });
  }

  receive(data: WorkspaceData) {
    const nextSnapshot = JSON.stringify(data.workspace);
    const nextUsage = JSON.stringify(data.usage);
    const workspaceChanged = nextSnapshot !== this.snapshotKey;
    const usageChanged = nextUsage !== this.usageKey;
    const busyChanged = data.usageBusy !== this.data.usageBusy;
    this.snapshotKey = nextSnapshot;
    this.usageKey = nextUsage;
    this.data = data;
    if (usageChanged) this.updateUsageButton();
    if (
      this.dialog.open &&
      !this.body.querySelector("form") &&
      ((this.panel !== "usage" && workspaceChanged) ||
        (this.panel === "usage" && (usageChanged || busyChanged)))
    )
      this.renderPanel();
  }

  receiveSessions(sessions: SessionInfo[]) {
    const previous = this.sessions;
    this.sessions = sessions;
    if (
      this.dialog.open &&
      this.panel === "projects" &&
      !this.body.querySelector("form") &&
      JSON.stringify(previous) !== JSON.stringify(sessions)
    )
      this.renderPanel();
  }

  syncSelection() {
    if (this.dialog.open && this.panel !== "usage") this.renderPanel();
  }

  setTitle(title: string) {
    if (this.projectTitle === title) return;
    this.projectTitle = title;
    if (this.dialog.open && this.panel === "projects")
      this.title.textContent = title;
  }

  close() {
    this.dialog.close();
  }

  /** Name of the project being viewed, once the desktop has sent its list. */
  currentName(): string | null {
    const snapshot = this.data.workspace;
    return (snapshot && this.currentProject(snapshot)?.name) ?? null;
  }

  private currentProject(snapshot: WorkspaceSnapshot) {
    const leaf = this.options.selectedLeaf();
    return (
      snapshot.projects.find(
        (project) => leaf !== null && project.leafIds.includes(leaf),
      ) ??
      snapshot.projects.find(
        (project) => project.id === snapshot.activeProjectId,
      )
    );
  }

  private open(panel: Panel) {
    this.panel = panel;
    this.gatewaySelection = null;
    this.feedback.hidden = true;
    this.renderPanel();
    if (this.dialog.open) return;
    // Closing hands the focus back, which would raise the keyboard again.
    if (document.activeElement instanceof HTMLElement)
      document.activeElement.blur();
    this.expanded = null;
    this.renderPanel();
    this.dialog.showModal();
    this.body.scrollTop = 0;
  }

  private activate(leaf: number) {
    if (!this.options.attach(leaf)) {
      this.showFeedback("桌面连接已断开", true);
      return;
    }
    this.dialog.close();
    this.syncSelection();
  }

  /** The desktop's pinned projects, plus the one being viewed. */
  private residents(snapshot: WorkspaceSnapshot): WorkspaceProject[] {
    const active = this.currentProject(snapshot);
    const byId = new Map(
      snapshot.projects.map((project) => [project.id, project]),
    );
    const visible = snapshot.residentIds.flatMap((id) => byId.get(id) ?? []);
    if (active && !visible.some((project) => project.id === active.id)) {
      let index = visible.length - 1;
      while (index >= 0 && visible[index]?.groupId !== active.groupId) index--;
      visible.splice(index < 0 ? visible.length : index + 1, 0, active);
    }
    return visible;
  }

  private updateUsageButton() {
    const usage = this.data.usage;
    this.usageButton.hidden = usage.length === 0;
    this.usageButton.replaceChildren(
      ...usage.map((card) => quotaGlyph(card, true)),
    );
    if (this.usageButton.hidden && this.panel === "usage" && this.dialog.open)
      this.dialog.close();
  }

  private renderPanel() {
    this.title.textContent = {
      projects: this.projectTitle,
      usage: "模型用量",
      gateway: "模型网关",
      files: "下载文件",
    }[this.panel];
    const main = this.panel === "projects";
    this.back.hidden = main;
    this.slots.info.hidden = !main;
    this.slots.actions.hidden = !main;
    const scroll = this.body.scrollTop;
    if (this.panel === "usage") this.renderUsage();
    else if (this.panel === "gateway") this.renderGateway();
    else if (this.panel === "files") this.renderFiles();
    else this.renderProjects();
    this.body.scrollTop = scroll;
  }

  /** Starts in the directory of the terminal being viewed, and stays where it
   *  was left until another terminal is. */
  private openFiles() {
    const leaf = this.options.selectedLeaf();
    if (this.folder === null || leaf !== this.folderLeaf) {
      this.folder = null;
      this.folderLeaf = leaf;
      const cwd = this.sessions.find((item) => item.id === leaf)?.cwd;
      void this.loadFolder(cwd ?? "");
    } else void this.loadFolder(this.folder.path);
    this.open("files");
  }

  private async loadFolder(path: string) {
    const request = ++this.folderRequest;
    try {
      const response = await fetch(`/files?path=${encodeURIComponent(path)}`);
      if (response.status === 401) throw new Error("登录已过期，请刷新页面");
      const body = (await response.json()) as Folder & { error?: string };
      if (request !== this.folderRequest) return;
      if (!response.ok) throw new Error(body.error ?? "读取目录失败");
      const moved = this.folder?.path !== body.path;
      this.folder = body;
      this.feedback.hidden = true;
      if (this.panel !== "files") return;
      this.renderPanel();
      if (moved) this.body.scrollTop = 0;
    } catch (error) {
      if (request !== this.folderRequest) return;
      // A remote or removed directory still leaves the drives to pick from.
      if (this.folder === null && path !== "") await this.loadFolder("");
      this.showFeedback(
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : "网络异常，请重试",
        true,
      );
    }
  }

  private async download(file: FileEntry, row: HTMLButtonElement) {
    const url = `/download?path=${encodeURIComponent(file.path)}`;
    row.disabled = true;
    try {
      // The browser reports a refused download only as "failed", so ask first.
      const check = await fetch(url, { method: "HEAD" });
      if (!check.ok)
        throw new Error(
          check.status === 401
            ? "登录已过期，请刷新页面"
            : check.status === 404
              ? "文件不存在，可能已被移动或删除"
              : check.status === 503
                ? "同时下载的文件过多，请稍后再试"
                : "无法读取这个文件，可能没有权限或正在被占用",
        );
      const link = document.createElement("a");
      link.href = url;
      link.download = file.name;
      document.body.append(link);
      link.click();
      link.remove();
      this.showFeedback(
        `已开始下载 ${file.name}，进度在浏览器的下载通知中`,
        false,
      );
    } catch (error) {
      this.showFeedback(
        error instanceof Error && !(error instanceof TypeError)
          ? error.message
          : "网络异常，请重试",
        true,
      );
    } finally {
      row.disabled = false;
    }
  }

  private renderFiles() {
    const folder = this.folder;
    if (!folder) {
      this.body.replaceChildren(html("p", "workspace-hint", "正在读取目录…"));
      return;
    }
    const controls = html("div", "workspace-tools");
    const parent = folder.parent;
    if (parent !== null)
      controls.append(button("上一级", () => void this.loadFolder(parent)));
    const order = button("最近修改在前", () => {
      this.newestFirst = !this.newestFirst;
      this.renderPanel();
      this.body.scrollTop = 0;
    });
    order.setAttribute("aria-pressed", String(this.newestFirst));
    controls.append(order);
    const list = html("div", "workspace-project-list");
    const entries = this.newestFirst
      ? [...folder.entries].sort((a, b) => b.modified - a.modified)
      : folder.entries;
    for (const entry of entries) {
      const row: HTMLButtonElement = button(
        "",
        () =>
          void (entry.dir
            ? this.loadFolder(entry.path)
            : this.download(entry, row)),
        "file-row",
      );
      row.append(html("span", "workspace-project-name", entry.name));
      const detail = [
        entry.dir ? "文件夹" : formatSize(entry.size),
        formatTime(entry.modified),
      ];
      row.append(
        html(
          "span",
          "workspace-project-place",
          detail.filter(Boolean).join(" · "),
        ),
      );
      row.dataset.dir = String(entry.dir);
      list.append(row);
    }
    if (!entries.length) list.append(html("p", "workspace-hint", "空文件夹"));
    if (folder.truncated)
      list.append(html("p", "workspace-hint", "内容过多，只显示前 2000 项"));
    this.body.replaceChildren(
      html("p", "workspace-hint", folder.path || "这台电脑"),
      controls,
      list,
    );
  }

  private renderUsage() {
    const controls = html("div", "workspace-tools");
    const refresh = button(
      this.data.usageBusy ? "刷新中" : "刷新",
      () => void this.perform({ kind: "refreshUsage" }),
    );
    refresh.disabled = this.busy || this.data.usageBusy;
    controls.append(refresh);
    const grid = html("div", "quota-grid");
    for (const card of this.data.usage) {
      const element = html("section", `quota-card quota-${card.letter}`);
      element.append(
        html("h3", "", card.agent),
        quotaClock("5 小时", card.short),
        quotaGlyph(card),
        quotaClock("本周", card.week),
      );
      if (card.failed)
        element.append(html("span", "workspace-error", "更新失败"));
      grid.append(element);
    }
    this.body.replaceChildren(controls, grid);
  }

  private renderProjects() {
    const snapshot = this.data.workspace;
    if (!snapshot) {
      this.body.replaceChildren(
        html("p", "workspace-hint", "正在读取桌面项目…"),
      );
      return;
    }
    const selected = this.currentProject(snapshot);
    const sections: HTMLElement[] = [];
    const residents = this.residents(snapshot);
    if (residents.length > 1 && snapshot.projects.length > residents.length) {
      const strip = html("nav", "resident-projects");
      strip.setAttribute("aria-label", "常驻项目");
      for (const project of residents) {
        const item = button(
          project.name,
          () => this.activate(project.activeLeafId),
          "resident-project",
        );
        item.setAttribute(
          "aria-current",
          project.id === selected?.id ? "true" : "false",
        );
        strip.append(item);
      }
      const section = html("section", "workspace-group");
      section.append(html("h3", "workspace-group-name", "常驻"), strip);
      sections.push(section);
    }
    const known = new Set(snapshot.groups.map((group) => group.id));
    for (const group of snapshot.groups)
      sections.push(
        this.groupSection(
          group,
          snapshot.projects.filter((project) => project.groupId === group.id),
          selected?.id,
          snapshot,
          true,
        ),
      );
    const loose = snapshot.projects.filter(
      (project) => !known.has(project.groupId),
    );
    if (loose.length)
      sections.push(
        this.groupSection(
          { id: "", name: "未分组" },
          loose,
          selected?.id,
          snapshot,
          false,
        ),
      );
    const create = button("＋ 新建分组", () => this.editGroup(create));
    create.classList.add("workspace-create");
    this.body.replaceChildren(...sections, create);
  }

  private groupSection(
    group: { id: string; name: string },
    members: WorkspaceProject[],
    selected: number | undefined,
    snapshot: WorkspaceSnapshot,
    editable: boolean,
  ) {
    const section = html("section", "workspace-group");
    const head = html("div", "workspace-group-head");
    const list = html("div", "workspace-project-list");
    const fold = button(
      group.name,
      () => {
        if (!this.folded.delete(group.id)) this.folded.add(group.id);
        paint();
      },
      "workspace-group-name",
    );
    fold.append(html("span", "workspace-group-count", String(members.length)));
    const paint = () => {
      list.hidden = this.folded.has(group.id);
      fold.setAttribute("aria-expanded", String(!list.hidden));
    };
    paint();
    head.append(fold);
    if (editable) {
      const rename = button(
        "重命名",
        () => this.editGroup(head, group),
        "workspace-tool",
      );
      rename.setAttribute("aria-label", `重命名分组 ${group.name}`);
      head.append(rename);
    }
    if (!members.length) list.append(html("p", "workspace-hint", "暂无项目"));
    for (const project of members)
      list.append(this.projectRow(project, project.id === selected, snapshot));
    section.append(head, list);
    return section;
  }

  private editGroup(anchor: HTMLElement, group?: { id: string; name: string }) {
    this.body.querySelector("form")?.remove();
    const form = html("form", "workspace-edit");
    const input = html("input", "workspace-control");
    input.type = "text";
    input.maxLength = 60;
    input.required = true;
    input.placeholder = "分组名称";
    input.setAttribute("aria-label", "分组名称");
    input.value = group?.name ?? "";
    const save = html("button", "workspace-button primary", "保存");
    save.type = "submit";
    form.append(
      input,
      save,
      button("取消", () => {
        form.remove();
        this.renderPanel();
      }),
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name) {
        input.focus();
        return;
      }
      save.disabled = true;
      void this.perform(
        group
          ? { kind: "renameGroup", groupId: group.id, name }
          : { kind: "createGroup", name },
      ).then((done) => {
        if (done) this.renderPanel();
        else save.disabled = false;
      });
    });
    anchor.after(form);
    input.focus();
    input.select();
  }

  private projectRow(
    project: WorkspaceProject,
    active: boolean,
    snapshot: WorkspaceSnapshot,
  ) {
    const row = html("div", "workspace-project-row");
    const pick = button(
      "",
      () => this.activate(project.activeLeafId),
      "workspace-project-pick",
    );
    pick.setAttribute("aria-current", active ? "true" : "false");
    pick.append(html("span", "workspace-project-name", project.name));
    const place = [
      this.directory(project.activeLeafId),
      project.leafIds.length > 1 ? `${project.leafIds.length} 个终端` : "",
    ].filter(Boolean);
    if (place.length)
      pick.append(html("span", "workspace-project-place", place.join(" · ")));
    row.append(pick);
    const targets = snapshot.groups.filter(
      (group) => group.id !== project.groupId,
    );
    if (project.leafIds.length < 2 && !targets.length) return row;
    const menu = html("div", "workspace-project-menu");
    const more = button(
      "···",
      () => {
        this.expanded = this.expanded === project.id ? null : project.id;
        this.renderPanel();
      },
      "workspace-tool",
    );
    more.setAttribute("aria-label", `${project.name} 的终端和分组操作`);
    more.setAttribute("aria-expanded", String(this.expanded === project.id));
    row.append(more);
    if (this.expanded !== project.id) return row;
    if (project.leafIds.length > 1) {
      menu.append(html("span", "workspace-hint", "打开终端"));
      project.leafIds.forEach((leaf, index) => {
        const place = this.directory(leaf);
        const item = button(`${index + 1}${place ? ` · ${place}` : ""}`, () =>
          this.activate(leaf),
        );
        item.setAttribute(
          "aria-pressed",
          String(leaf === this.options.selectedLeaf()),
        );
        menu.append(item);
      });
    }
    if (targets.length) {
      menu.append(html("span", "workspace-hint", "移到分组"));
      for (const group of targets)
        menu.append(
          button(
            group.name,
            () =>
              void this.perform({
                kind: "moveProject",
                projectId: project.id,
                groupId: group.id,
              }).then((done) => {
                if (done) this.expanded = null;
              }),
          ),
        );
    }
    row.append(menu);
    return row;
  }

  private directory(leaf: number): string {
    const session = this.sessions.find((item) => item.id === leaf);
    return (
      session?.cwd?.split(/[\\/]/).filter(Boolean).slice(-2).join("/") ?? ""
    );
  }

  private renderGateway() {
    const snapshot = this.data.workspace;
    if (!snapshot) {
      this.body.replaceChildren(
        html("p", "workspace-hint", "正在读取桌面网关…"),
      );
      return;
    }
    const project = this.currentProject(snapshot);
    const scope = project ? this.scope : "global";
    const context = `${this.agent}:${scope === "project" ? project?.id : "global"}`;
    if (context !== this.gatewayContext) {
      this.gatewayContext = context;
      this.gatewaySelection = null;
    }
    const agents = html("nav", "workspace-groups");
    agents.setAttribute("aria-label", "网关客户端");
    for (const agent of Object.keys(GATEWAY_AGENTS) as GatewayAgent[]) {
      const item = button(
        GATEWAY_AGENTS[agent],
        () => {
          this.agent = agent;
          this.gatewaySelection = null;
          this.renderPanel();
        },
        "workspace-chip",
      );
      item.setAttribute("aria-pressed", String(agent === this.agent));
      agents.append(item);
    }
    const scopes = html("nav", "workspace-groups");
    scopes.setAttribute("aria-label", "网关生效范围");
    for (const option of ["project", "global"] as const) {
      const item = button(
        option === "project" ? "当前项目" : "全局",
        () => {
          this.scope = option;
          this.gatewaySelection = null;
          this.renderPanel();
        },
        "workspace-chip",
      );
      item.disabled = option === "project" && !project;
      item.setAttribute("aria-pressed", String(option === scope));
      scopes.append(item);
    }
    const select = html("select", "workspace-control");
    select.setAttribute("aria-label", "网关供应商");
    const providers = snapshot.providers.filter(
      (provider) => provider.agent === this.agent,
    );
    const route =
      scope === "project"
        ? project?.routes[this.agent]
        : snapshot.globalRoutes[this.agent];
    const configured =
      route === undefined && scope === "project"
        ? "inherit"
        : route
          ? `provider:${route}`
          : "direct";
    const options = [
      ...(scope === "project" ? [{ value: "inherit", label: "跟随全局" }] : []),
      { value: "direct", label: "直连" },
      ...providers.map((provider) => ({
        value: `provider:${provider.id}`,
        label: provider.model
          ? `${provider.name} · ${provider.model}`
          : provider.name,
      })),
    ];
    if (!options.some((option) => option.value === configured)) {
      options.push({ value: configured, label: "原供应商已移除" });
    }
    for (const { value, label } of options) {
      const option = html("option", "", label);
      option.value = value;
      option.disabled =
        value.startsWith("provider:") &&
        !providers.some((provider) => `provider:${provider.id}` === value);
      select.append(option);
    }
    select.value = options.some((item) => item.value === this.gatewaySelection)
      ? (this.gatewaySelection ?? configured)
      : configured;
    const apply = button(
      "应用",
      () => {
        const value = select.value;
        apply.disabled = true;
        void this.perform({
          kind: "gatewayRoute",
          agent: this.agent,
          projectId: scope === "project" ? (project?.id ?? null) : null,
          route:
            value === "inherit"
              ? { kind: "inherit" }
              : value === "direct"
                ? { kind: "direct" }
                : { kind: "provider", id: value.slice("provider:".length) },
        }).then((done) => {
          if (done && this.gatewayContext === context) {
            this.gatewaySelection = null;
            if (this.dialog.open && this.panel === "gateway")
              this.renderPanel();
          }
        });
      },
      "workspace-button primary",
    );
    const update = () => {
      apply.disabled =
        this.busy ||
        !select.value ||
        select.value === configured ||
        select.selectedOptions[0]?.disabled === true;
    };
    select.addEventListener("change", () => {
      this.gatewaySelection = select.value;
      update();
    });
    update();
    const field = html("div", "workspace-gateway-field");
    field.append(select, apply);
    const effective =
      route === undefined && scope === "project"
        ? snapshot.globalRoutes[this.agent]
        : route;
    const name =
      providers.find((item) => item.id === effective)?.name ?? "直连";
    this.body.replaceChildren(
      agents,
      scopes,
      html(
        "p",
        "workspace-hint",
        `${scope === "project" ? (project?.name ?? "当前项目") : "全局"} · 当前 ${name}`,
      ),
      field,
    );
  }

  private async perform(action: WorkspaceAction) {
    if (this.busy) return false;
    this.busy = true;
    this.dialog.setAttribute("aria-busy", "true");
    this.feedback.hidden = true;
    try {
      const message = await this.options.request(action);
      if (message) this.showFeedback(message, false);
      return true;
    } catch (error) {
      this.showFeedback(
        error instanceof Error ? error.message : "操作失败",
        true,
      );
      return false;
    } finally {
      this.busy = false;
      this.dialog.setAttribute("aria-busy", "false");
      if (this.dialog.open && this.panel !== "projects") this.renderPanel();
    }
  }

  private showFeedback(message: string, failed: boolean) {
    if (!this.dialog.open) {
      this.options.notice(message);
      return;
    }
    this.feedback.textContent = message;
    this.feedback.dataset.failed = String(failed);
    this.feedback.hidden = false;
  }
}
