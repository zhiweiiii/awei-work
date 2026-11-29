import { usePreferencesStore } from "@/modules/settings/preferences";
import { updateClaudeGateway } from "@/modules/settings/store";
import type { TerminalTab } from "@/modules/tabs";
import {
  leafCwd,
  leafGatewayRoutes,
  leafHasForegroundProcess,
  liveLeafIds,
  respawnSession,
} from "@/modules/terminal";
import {
  GATEWAY_GLOBAL_KEYS,
  type GatewayAgent,
  type GatewayRoutes,
  supportsGatewayAgent,
  syncGatewayConfig,
} from "@/modules/terminal/lib/gatewayRoutes";
import { leafIds } from "@/modules/terminal/lib/panes";
import { invoke } from "@tauri-apps/api/core";

export type GatewayTestResult = {
  ok: boolean;
  latencyMs: number;
  httpStatus: number | null;
  model: string | null;
  message: string;
};

export class GatewayProbeError extends Error {
  constructor(public readonly result: GatewayTestResult) {
    super(result.message);
  }
}

export async function restartIdleLeaves(leaves: number[]): Promise<number> {
  let pending = 0;
  for (const id of leaves) {
    if (await leafHasForegroundProcess(id)) {
      pending++;
    } else if (!(await respawnSession(id, leafCwd(id) ?? undefined))) {
      pending++;
    }
  }
  return pending;
}

type RouteAction = {
  agent: GatewayAgent;
  projectId: number | null;
  providerId: string | null | undefined;
  readProject: (id: number) => TerminalTab | undefined;
  changeProject: (id: number, routes: GatewayRoutes) => boolean;
  stillCurrent?: () => boolean;
};

let applying = false;

export async function applyGatewayRoute({
  agent,
  projectId,
  providerId,
  readProject,
  changeProject,
  stillCurrent,
}: RouteAction): Promise<number> {
  if (applying) throw new Error("正在更新网关，请稍后重试");
  if (projectId !== null && !readProject(projectId)) {
    throw new Error("项目已关闭");
  }
  applying = true;
  try {
    const config = usePreferencesStore.getState().claudeGateway;
    const provider =
      typeof providerId === "string"
        ? config.providers.find(
            (item) =>
              item.id === providerId && supportsGatewayAgent(item, agent),
          )
        : undefined;
    if (typeof providerId === "string" && !provider)
      throw new Error("所选供应商已移除或不兼容");
    if (provider) {
      const result = await invoke<GatewayTestResult>("gateway_test_provider", {
        provider,
      });
      if (!result.ok) throw new GatewayProbeError(result);
    }
    if (stillCurrent && !stillCurrent()) throw new Error("网关面板已切换");
    const latest = usePreferencesStore.getState().claudeGateway;
    const checkProvider = (current: typeof latest) => {
      if (
        provider &&
        !current.providers.some(
          (item) => JSON.stringify(item) === JSON.stringify(provider),
        )
      )
        throw new Error("供应商配置已变化，请重新选择");
    };
    if (projectId === null) {
      const next = await updateClaudeGateway(latest, (current) => {
        if (stillCurrent && !stillCurrent()) throw new Error("网关面板已切换");
        checkProvider(current);
        return { ...current, [GATEWAY_GLOBAL_KEYS[agent]]: providerId ?? null };
      });
      usePreferencesStore.setState({ claudeGateway: next });
      await syncGatewayConfig(next);
      return await restartIdleLeaves(
        liveLeafIds().filter(
          (id) => leafGatewayRoutes(id)?.[agent] === undefined,
        ),
      );
    }
    await syncGatewayConfig(latest);
    if (stillCurrent && !stillCurrent()) throw new Error("网关面板已切换");
    checkProvider(usePreferencesStore.getState().claudeGateway);
    const project = readProject(projectId);
    if (!project) throw new Error("项目已关闭");
    const routes = { ...project.gatewayRoutes };
    if (providerId === undefined) delete routes[agent];
    else routes[agent] = providerId;
    if (!changeProject(projectId, routes)) throw new Error("项目已关闭");
    const live = new Set(liveLeafIds());
    return await restartIdleLeaves(
      leafIds(project.paneTree).filter((id) => live.has(id)),
    );
  } finally {
    applying = false;
  }
}
