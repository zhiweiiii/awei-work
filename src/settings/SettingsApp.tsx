import { cn } from "@/lib/utils";
import { WindowControls } from "@/components/WindowControls";
import { USE_CUSTOM_WINDOW_CONTROLS } from "@/lib/platform";
import type { SettingsTab } from "@/modules/settings/openSettingsWindow";
import { usePreferencesStore } from "@/modules/settings/preferences";
import {
  GitBranchIcon,
  InformationCircleIcon,
  KeyboardIcon,
  PaintBoardIcon,
  Settings01Icon,
  SourceCodeIcon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { type JSX, useEffect, useState } from "react";
import { errorToast } from "@/lib/errorToast";
import { AboutSection } from "./sections/AboutSection";
import { EditorSection } from "./sections/EditorSection";
import { GeneralSection } from "./sections/GeneralSection";
import { ShortcutsSection } from "./sections/ShortcutsSection";
import { ThemesSection } from "./sections/ThemesSection";
import { VersionControlSection } from "./sections/VersionControlSection";

const TABS: {
  id: SettingsTab;
  label: string;
  icon: typeof Settings01Icon;
  component: () => JSX.Element;
}[] = [
  {
    id: "general",
    label: "通用",
    icon: Settings01Icon,
    component: GeneralSection,
  },
  {
    id: "editor",
    label: "编辑器",
    icon: SourceCodeIcon,
    component: EditorSection,
  },
  {
    id: "version-control",
    label: "版本管理",
    icon: GitBranchIcon,
    component: VersionControlSection,
  },
  {
    id: "themes",
    label: "主题",
    icon: PaintBoardIcon,
    component: ThemesSection,
  },
  {
    id: "shortcuts",
    label: "快捷键",
    icon: KeyboardIcon,
    component: ShortcutsSection,
  },
  {
    id: "about",
    label: "关于",
    icon: InformationCircleIcon,
    component: AboutSection,
  },
];

const VALID_TABS: SettingsTab[] = [
  "general",
  "editor",
  "version-control",
  "themes",
  "shortcuts",
  "about",
];

function readInitialTab(): SettingsTab {
  if (typeof window === "undefined") return "general";
  const url = new URL(window.location.href);
  const t = url.searchParams.get("tab");
  if (t && (VALID_TABS as string[]).includes(t)) return t as SettingsTab;
  return "general";
}

export function SettingsApp() {
  const [active, setActive] = useState<SettingsTab>(readInitialTab);
  const init = usePreferencesStore((s) => s.init);
  const ActiveSection = TABS.find((t) => t.id === active)?.component;

  useEffect(() => {
    void init().catch((error) => errorToast("加载设置失败", error));
  }, [init]);

  useEffect(() => {
    let alive = true;
    let cleanup: (() => void) | undefined;
    const apply = (detail: string) => {
      if (alive && (VALID_TABS as string[]).includes(detail)) {
        setActive(detail as SettingsTab);
      }
    };
    void getCurrentWebviewWindow()
      .listen<string>("terax:settings-tab", (e) => apply(e.payload))
      .then((unlisten) => {
        if (alive) cleanup = unlisten;
        else unlisten();
      })
      .catch((error) => errorToast("监听设置跳转失败", error));
    return () => {
      alive = false;
      cleanup?.();
    };
  }, []);

  return (
    <div className="flex h-screen overflow-hidden bg-chrome text-foreground">
      <nav
        data-tauri-drag-region
        aria-label="设置分类"
        className="flex w-44 shrink-0 select-none flex-col gap-0.5 p-2"
      >
        <h1
          data-tauri-drag-region
          className="flex h-9 items-center px-2.5 text-[13px] font-semibold"
        >
          设置
        </h1>
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            aria-current={active === t.id ? "page" : undefined}
            onClick={() => setActive(t.id)}
            className={cn(
              "flex h-8 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-left text-[12.5px] outline-none transition-colors focus-visible:ring-1 focus-visible:ring-ring",
              active === t.id
                ? "bg-foreground/[0.08] font-medium text-foreground"
                : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
            )}
          >
            <HugeiconsIcon
              icon={t.icon}
              size={15}
              strokeWidth={1.75}
              className={active === t.id ? "text-primary" : undefined}
            />
            {t.label}
          </button>
        ))}
      </nav>
      <div className="flex min-w-0 flex-1 flex-col pr-1.5 pb-1.5">
        <header
          data-tauri-drag-region
          className="flex h-9 shrink-0 select-none items-center justify-end"
        >
          {USE_CUSTOM_WINDOW_CONTROLS && <WindowControls closeOnly />}
        </header>
        <main className="terax-canvas min-h-0 flex-1 overflow-y-auto rounded-xl bg-background px-8 pt-6 pb-8 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <div
            key={active}
            className="terax-surface-in mx-auto w-full max-w-160"
          >
            {ActiveSection && <ActiveSection />}
          </div>
        </main>
      </div>
    </div>
  );
}
