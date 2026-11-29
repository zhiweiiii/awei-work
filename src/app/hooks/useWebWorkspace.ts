import { usePreferencesStore } from "@/modules/settings/preferences";
import { useSpaces } from "@/modules/spaces";
import { refreshWebUsage } from "@/modules/statusbar/lib/webUsage";
import type { Tab, TerminalTab } from "@/modules/tabs";
import {
  applyGatewayRoute,
  GatewayProbeError,
} from "@/modules/terminal/lib/applyGatewayRoute";
import {
  type GatewayRoutes,
  resolvedGatewayRoutes,
  supportsGatewayAgent,
} from "@/modules/terminal/lib/gatewayRoutes";
import { leafIds } from "@/modules/terminal/lib/panes";
import {
  GATEWAY_AGENTS,
  type GatewayAgent,
  type WorkspaceAction,
  type WorkspaceSnapshot,
} from "@/web/workspaceProtocol";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef } from "react";

type Args = {
  tabs: Tab[];
  tabsRef: { current: Tab[] };
  activeProjectId: number | null;
  residentTabs: TerminalTab[];
  moveProject: (id: number, groupId: string, beforeId: number | null) => void;
  changeProjectRoute: (id: number, routes: GatewayRoutes) => boolean;
};

export function useWebWorkspace(args: Args) {
  const { tabs, residentTabs, activeProjectId } = args;
  const groups = useSpaces((state) => state.spaces);
  const activeGroupId = useSpaces((state) => state.activeId);
  const config = usePreferencesStore((state) => state.claudeGateway);
  const latest = useRef(args);
  const previousSnapshot = useRef("");
  latest.current = args;

  useEffect(() => {
    const projects = tabs.flatMap((tab) =>
      tab.kind === "terminal"
        ? [
            {
              id: tab.id,
              groupId: tab.spaceId,
              name: tab.customTitle ?? tab.title,
              leafIds: leafIds(tab.paneTree),
              activeLeafId: tab.activeLeafId,
              routes: tab.gatewayRoutes ?? {},
            },
          ]
        : [],
    );
    const snapshot: WorkspaceSnapshot = {
      activeGroupId,
      activeProjectId: projects.some(
        (project) => project.id === activeProjectId,
      )
        ? activeProjectId
        : null,
      groups: groups.map(({ id, name }) => ({ id, name })),
      projects,
      residentIds: residentTabs.map((tab) => tab.id),
      providers: config.providers.flatMap((provider) => {
        const { id, name, models } = provider;
        const agent = (Object.keys(GATEWAY_AGENTS) as GatewayAgent[]).find(
          (agent) => supportsGatewayAgent(provider, agent),
        );
        return agent
          ? [
              {
                id,
                name: name === provider.baseUrl ? "供应商" : name,
                model:
                  models.default || Object.values(models).find(Boolean) || "",
                agent,
              },
            ]
          : [];
      }),
      globalRoutes: resolvedGatewayRoutes(config, undefined),
    };
    const signature = JSON.stringify(snapshot);
    if (previousSnapshot.current === signature) return;
    previousSnapshot.current = signature;
    void invoke("web_sync_workspace", { snapshot }).catch((error) => {
      if (previousSnapshot.current === signature) previousSnapshot.current = "";
      console.warn("web workspace sync failed", error);
    });
  }, [tabs, groups, activeGroupId, activeProjectId, residentTabs, config]);

  useEffect(() => {
    let disposed = false;
    let release: (() => void) | undefined;
    let busy = false;
    void listen<{ requestId: number; action: WorkspaceAction }>(
      "terax:web-workspace-action",
      ({ payload: { action, requestId } }) => {
        const respond = (accepted: boolean, message?: string) =>
          invoke("web_workspace_reply", {
            requestId,
            reply: { accepted, message: message ?? null },
          }).catch((error) =>
            console.warn("web workspace reply failed", error),
          );
        if (disposed || busy) {
          void respond(false, "桌面端正在处理另一项操作");
          return;
        }
        busy = true;
        void runAction(latest.current, action)
          .then(
            (message) => respond(true, message),
            (error: unknown) =>
              respond(
                false,
                error instanceof GatewayProbeError
                  ? "供应商测试失败，请在桌面检查接口配置"
                  : error instanceof Error
                    ? error.message
                    : "操作失败，请检查桌面端",
              ),
          )
          .finally(() => {
            busy = false;
          });
      },
    )
      .then((off) => {
        if (disposed) off();
        else release = off;
      })
      .catch((error) => console.warn("web workspace listener failed", error));
    return () => {
      disposed = true;
      release?.();
    };
  }, []);
}

async function runAction(
  { tabsRef, moveProject, changeProjectRoute }: Args,
  action: WorkspaceAction,
): Promise<string | undefined> {
  const spaces = useSpaces.getState();
  const readProject = (id: number) =>
    tabsRef.current.find(
      (tab): tab is TerminalTab => tab.kind === "terminal" && tab.id === id,
    );
  switch (action.kind) {
    case "createGroup":
      spaces.create({ name: action.name.trim(), root: null });
      return;
    case "renameGroup":
      if (!spaces.spaces.some((space) => space.id === action.groupId))
        throw new Error("分组已移除");
      spaces.rename(action.groupId, action.name.trim());
      return;
    case "moveProject":
      if (!readProject(action.projectId)) throw new Error("项目已关闭");
      if (!spaces.spaces.some((space) => space.id === action.groupId))
        throw new Error("分组已移除");
      moveProject(action.projectId, action.groupId, null);
      return;
    case "refreshUsage":
      await refreshWebUsage();
      return;
    case "gatewayRoute": {
      const pending = await applyGatewayRoute({
        agent: action.agent,
        projectId: action.projectId,
        providerId:
          action.route.kind === "provider"
            ? action.route.id
            : action.route.kind === "direct"
              ? null
              : undefined,
        readProject,
        changeProject: changeProjectRoute,
      });
      return pending ? `${pending} 个命令行将在重开后应用` : "网关已更新";
    }
  }
}
