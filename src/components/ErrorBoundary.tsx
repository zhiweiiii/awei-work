import { WindowControls } from "@/components/WindowControls";
import { Component, type ErrorInfo, type ReactNode } from "react";

type Props = {
  children: ReactNode;
  /** Covers the whole window, so it brings its own title bar and reload. */
  screen?: boolean;
};

export class ErrorBoundary extends Component<Props, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: unknown) {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error("[awei-work] render failed:", error, info.componentStack);
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    const { screen } = this.props;
    return (
      <div
        className={`flex flex-col bg-background text-foreground ${screen ? "h-screen" : "h-full"}`}
      >
        {screen ? (
          <div
            data-tauri-drag-region
            className="flex h-10 shrink-0 items-center justify-end"
          >
            <WindowControls />
          </div>
        ) : null}
        <div
          role="alert"
          className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-4 text-center text-xs text-muted-foreground"
        >
          <p className="text-sm font-medium text-foreground">
            {screen ? "界面出错了" : "此区域出错了，其他部分不受影响"}
          </p>
          <p className="max-h-40 max-w-lg select-text overflow-y-auto break-words font-mono text-[11px]">
            {error.message}
          </p>
          {screen ? (
            <p>重新加载会结束当前终端，已保存的项目不受影响。</p>
          ) : null}
          <button
            type="button"
            className="rounded-md border border-border px-3 py-1.5 text-foreground hover:bg-accent"
            onClick={() =>
              screen ? window.location.reload() : this.setState({ error: null })
            }
          >
            {screen ? "重新加载" : "重试"}
          </button>
        </div>
      </div>
    );
  }
}
