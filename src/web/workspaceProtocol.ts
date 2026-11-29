export const GATEWAY_AGENTS = {
  claude: "Claude Code",
  codex: "Codex",
  agy: "Anti",
} as const;

export type GatewayAgent = keyof typeof GATEWAY_AGENTS;
export type GatewayRoutes = Partial<Record<GatewayAgent, string | null>>;

export type WorkspaceGroup = { id: string; name: string };
export type WorkspaceProject = {
  id: number;
  groupId: string;
  name: string;
  leafIds: number[];
  activeLeafId: number;
  routes: GatewayRoutes;
};
export type WorkspaceSnapshot = {
  activeGroupId: string | null;
  activeProjectId: number | null;
  groups: WorkspaceGroup[];
  projects: WorkspaceProject[];
  residentIds: number[];
  providers: { id: string; name: string; model: string; agent: GatewayAgent }[];
  globalRoutes: GatewayRoutes;
};

export type WorkspaceRoute =
  | { kind: "inherit" }
  | { kind: "direct" }
  | { kind: "provider"; id: string };

export type WorkspaceAction =
  | { kind: "createGroup"; name: string }
  | { kind: "renameGroup"; groupId: string; name: string }
  | { kind: "moveProject"; projectId: number; groupId: string }
  | {
      kind: "gatewayRoute";
      projectId: number | null;
      agent: GatewayAgent;
      route: WorkspaceRoute;
    }
  | { kind: "refreshUsage" };

export const QUOTA_GLYPHS = {
  C: "M71 19a25 25 0 1 0 0 38",
  O: "M48 13a25 25 0 1 1 0 50a25 25 0 1 1 0-50",
  A: "M23 63 48 13 73 63M32 46h32",
} as const;

export type QuotaHint = { percent: number | null; reset: string | null };
export type WorkspaceUsageCard = {
  letter: keyof typeof QUOTA_GLYPHS;
  agent: string;
  short: QuotaHint;
  week: QuotaHint;
  failed: boolean;
};
export type WorkspaceData = {
  workspace: WorkspaceSnapshot | null;
  usage: WorkspaceUsageCard[];
  usageBusy: boolean;
};

export function isWorkspaceData(value: unknown): value is WorkspaceData {
  if (!value || typeof value !== "object") return false;
  const data = value as Partial<WorkspaceData>;
  const workspace = data.workspace;
  return (
    Array.isArray(data.usage) &&
    typeof data.usageBusy === "boolean" &&
    (workspace === null ||
      (!!workspace &&
        Array.isArray(workspace.groups) &&
        Array.isArray(workspace.projects) &&
        Array.isArray(workspace.residentIds) &&
        Array.isArray(workspace.providers) &&
        !!workspace.globalRoutes))
  );
}
