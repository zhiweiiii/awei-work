import type { PaletteItem } from "@/modules/command-palette";
import { labelFor } from "@/modules/tabs/lib/tabLabel";
import type { TerminalTab } from "@/modules/tabs/lib/useTabs";
import {
  leafIds,
  ptyIdForLeaf,
  tabAgentStatus,
  useAgentActivityStore,
} from "@/modules/terminal";
import { ComputerTerminal02Icon } from "@hugeicons/core-free-icons";
import type { SpaceMeta } from "./store";

const STATE_LABEL = {
  attention: "等你确认",
  working: "运行中",
  finished: "已完成",
};

/** Palette rows for switching project, most recently used first. */
export function projectCommands(
  projects: TerminalTab[],
  spaces: SpaceMeta[],
  currentId: number | null,
  onSelect: (project: TerminalTab) => void,
): PaletteItem[] {
  const { phases, agents } = useAgentActivityStore.getState();
  return projects
    .filter((project) => project.id !== currentId)
    .sort((a, b) => (b.lastUsedAt ?? 0) - (a.lastUsedAt ?? 0))
    .map((project) => {
      const group = spaces.find((space) => space.id === project.spaceId)?.name;
      const ptys = leafIds(project.paneTree)
        .map(ptyIdForLeaf)
        .filter((id) => id !== null);
      const { state } = tabAgentStatus(phases, agents, ptys);
      return {
        id: `project:${project.id}`,
        title: labelFor(project),
        group: "项目",
        keywords: group ? [group] : [],
        icon: ComputerTerminal02Icon,
        trailing: [state && STATE_LABEL[state], group]
          .filter(Boolean)
          .join(" · "),
        run: () => onSelect(project),
      };
    });
}
