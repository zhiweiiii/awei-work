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

type Panel = "projects" | "usage" | "gateway";
type Options = {
  attach: (leafId: number) => boolean;
  request: (action: WorkspaceAction) => Promise<string | null>;
  selectedLeaf: () => number | null;
  notice: (message: string) => void;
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
  private readonly strip = html("nav", "resident-projects");
  private readonly usageButton: HTMLButtonElement;
  private readonly gatewayButton: HTMLButtonElement;
  private data: WorkspaceData = {
    workspace: null,
    usage: [],
    usageBusy: false,
  };
  private sessions: SessionInfo[] = [];
  private panel: Panel = "projects";
  private group: string | null = null;
  private agent: GatewayAgent = "claude";
  private scope: "project" | "global" = "project";
  private gatewaySelection: string | null = null;
  private gatewayContext = "";
  private busy = false;
  private snapshotKey = "";
  private usageKey = "";
  private stripKey = "";
  private residents: WorkspaceProject[] = [];
  private count: HTMLElement = html("span");

  constructor(
    app: HTMLElement,
    toolbar: HTMLElement,
    private readonly projectsButton: HTMLButtonElement,
    private readonly options: Options,
  ) {
    this.dialog.setAttribute("aria-labelledby", "mobile-workspace-title");
    this.title.id = "mobile-workspace-title";
    this.strip.setAttribute("aria-label", "常驻项目");
    this.strip.hidden = true;
    this.usageButton = button(
      "用量",
      () => this.open("usage"),
      "workspace-tool",
    );
    this.usageButton.setAttribute("aria-label", "模型用量");
    this.usageButton.hidden = true;
    this.gatewayButton = button(
      "网关",
      () => this.open("gateway"),
      "workspace-tool",
    );
    toolbar.append(this.usageButton, this.gatewayButton);
    const close = button("关闭", () => this.dialog.close(), "workspace-tool");
    const head = html("header", "workspace-sheet-head");
    head.append(this.title, close);
    this.feedback.hidden = true;
    this.feedback.setAttribute("role", "status");
    this.dialog.append(head, this.feedback, this.strip, this.body);
    app.append(this.dialog);
    this.count = projectsButton.querySelector("#project-count") ?? this.count;
    projectsButton.addEventListener("click", () => this.open("projects"));
    this.watchSwipe();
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
    if (workspaceChanged) this.updateStrip();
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
    this.updateStrip();
    if (this.dialog.open && this.panel !== "usage") this.renderPanel();
  }

  /** Name of the project being viewed, once the desktop has sent its list. */
  currentName(): string | null {
    const snapshot = this.data.workspace;
    return (snapshot && this.currentProject(snapshot)?.name) ?? null;
  }

  /** Swipe the project name to go to the neighbouring resident project. */
  private watchSwipe() {
    let start: { x: number; y: number } | null = null;
    this.projectsButton.addEventListener(
      "touchstart",
      (event) => {
        const touch = event.touches.length === 1 ? event.touches[0] : null;
        start = touch ? { x: touch.clientX, y: touch.clientY } : null;
      },
      { passive: true },
    );
    this.projectsButton.addEventListener(
      "touchend",
      (event) => {
        const touch = event.changedTouches[0];
        if (!start || !touch) return;
        const dx = touch.clientX - start.x;
        const dy = touch.clientY - start.y;
        start = null;
        if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy) * 2) return;
        event.preventDefault();
        this.step(dx < 0 ? 1 : -1);
      },
      { passive: false },
    );
  }

  private step(offset: number) {
    const snapshot = this.data.workspace;
    const active = snapshot && this.currentProject(snapshot);
    const index = this.residents.findIndex(({ id }) => id === active?.id);
    const next = index < 0 ? undefined : this.residents[index + offset];
    if (next) this.activate(next.activeLeafId);
    else
      this.options.notice(offset > 0 ? "已是最后一个项目" : "已是第一个项目");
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
    if (panel === "projects" && this.group === null)
      this.group = this.data.workspace?.activeGroupId ?? "";
    this.renderPanel();
    if (!this.dialog.open) this.dialog.showModal();
  }

  private activate(leaf: number) {
    if (!this.options.attach(leaf)) {
      this.showFeedback("桌面连接已断开", true);
      return;
    }
    this.dialog.close();
    this.syncSelection();
  }

  private updateStrip() {
    const snapshot = this.data.workspace;
    if (!snapshot) {
      this.residents = [];
      this.stripKey = "";
      this.paintSwitch(0);
      return;
    }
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
    const key = JSON.stringify([
      active?.id,
      visible.map(({ id, groupId, name, activeLeafId }) => [
        id,
        groupId,
        name,
        activeLeafId,
      ]),
    ]);
    if (this.stripKey === key) return;
    this.stripKey = key;
    this.residents = visible;
    this.paintSwitch(visible.findIndex(({ id }) => id === active?.id) + 1);
    this.strip.replaceChildren(
      ...visible.map((project) => {
        const selected = project.id === active?.id;
        const element = button(
          project.name,
          () => this.activate(project.activeLeafId),
          "resident-project",
        );
        element.setAttribute("aria-label", project.name);
        element.setAttribute("aria-current", selected ? "true" : "false");
        return element;
      }),
    );
  }

  private paintSwitch(position: number) {
    const total = this.residents.length;
    this.count.hidden = total < 2 || position < 1;
    this.count.textContent = `${position}/${total}`;
    this.strip.hidden = this.panel !== "projects" || total < 2;
    const name = this.currentName();
    this.projectsButton.setAttribute(
      "aria-label",
      name ? `切换项目，当前 ${name}` : "切换项目",
    );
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
      projects: "项目",
      usage: "模型用量",
      gateway: "模型网关",
    }[this.panel];
    this.strip.hidden = this.panel !== "projects" || this.residents.length < 2;
    const scroll = this.body.scrollTop;
    if (this.panel === "usage") this.renderUsage();
    else if (this.panel === "gateway") this.renderGateway();
    else this.renderProjects();
    this.body.scrollTop = scroll;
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
    const groups = snapshot.groups;
    if (this.group && !groups.some((group) => group.id === this.group))
      this.group = "";
    const filter = html("nav", "workspace-groups");
    filter.setAttribute("aria-label", "分组");
    for (const group of [{ id: "", name: "全部" }, ...groups]) {
      const chip = button(
        group.name,
        () => {
          this.group = group.id;
          this.body.scrollTop = 0;
          this.renderPanel();
        },
        "workspace-chip",
      );
      chip.setAttribute("aria-pressed", String(this.group === group.id));
      filter.append(chip);
    }
    const controls = html("div", "workspace-tools");
    controls.append(button("新建分组", () => this.editGroup()));
    const currentGroup = groups.find((group) => group.id === this.group);
    if (currentGroup)
      controls.append(button("重命名分组", () => this.editGroup(currentGroup)));
    const projects = html("div", "workspace-project-list");
    for (const group of groups.filter(
      (group) => !this.group || this.group === group.id,
    )) {
      const section = html("section", "workspace-group");
      if (!this.group) section.append(html("h3", "", group.name));
      const members = snapshot.projects.filter(
        (project) => project.groupId === group.id,
      );
      if (!members.length)
        section.append(html("p", "workspace-hint", "暂无项目"));
      for (const project of members) {
        section.append(
          this.projectRow(project, project.id === selected?.id, snapshot),
        );
      }
      projects.append(section);
    }
    this.body.replaceChildren(filter, controls, projects);
  }

  private editGroup(group?: { id: string; name: string }) {
    const existing = this.body.querySelector("form");
    if (existing) existing.remove();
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
      button("取消", () => form.remove()),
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
    this.body.querySelector(".workspace-tools")?.after(form);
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
      project.name,
      () => this.activate(project.activeLeafId),
      "workspace-project-pick",
    );
    pick.setAttribute("aria-current", active ? "true" : "false");
    if (snapshot.residentIds.includes(project.id))
      pick.append(html("span", "workspace-resident-dot"));
    row.append(pick);
    if (project.leafIds.length > 1 || snapshot.groups.length > 1) {
      const details = html("details", "workspace-project-actions");
      const summary = html("summary", "workspace-tool", "···");
      summary.setAttribute("aria-label", `${project.name} 的分屏和分组操作`);
      details.append(summary);
      const actions = html("div", "workspace-project-menu");
      if (project.leafIds.length > 1) {
        project.leafIds.forEach((leaf, index) => {
          const session = this.sessions.find((item) => item.id === leaf);
          const directory = session?.cwd?.split(/[\\/]/).filter(Boolean).pop();
          actions.append(
            button(
              `终端 ${index + 1}${directory ? ` · ${directory}` : ""}`,
              () => this.activate(leaf),
            ),
          );
        });
      }
      if (snapshot.groups.length > 1) {
        const move = html("select", "workspace-control");
        move.setAttribute("aria-label", `移动 ${project.name} 到分组`);
        const placeholder = html("option", "", "移动到分组…");
        placeholder.value = "";
        move.append(placeholder);
        for (const group of snapshot.groups) {
          if (group.id === project.groupId) continue;
          const option = html("option", "", group.name);
          option.value = group.id;
          move.append(option);
        }
        move.addEventListener("change", () => {
          if (move.value)
            void this.perform({
              kind: "moveProject",
              projectId: project.id,
              groupId: move.value,
            });
          move.value = "";
        });
        actions.append(move);
      }
      details.append(actions);
      row.append(details);
    }
    return row;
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
