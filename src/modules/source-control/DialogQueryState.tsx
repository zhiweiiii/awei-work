import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { ReactNode } from "react";

export function DialogQueryState({
  busy,
  label,
  error,
  onRetry,
  children,
}: {
  busy: boolean;
  label: string;
  error: ReactNode;
  onRetry: () => void;
  children: ReactNode;
}) {
  if (busy)
    return (
      <div className="flex items-center justify-center gap-2 py-10 text-[11px] text-muted-foreground">
        <Spinner className="size-3" />
        {label}
      </div>
    );
  if (error)
    return (
      <div className="grid gap-2 py-6 text-center">
        <div className="px-4 text-xs text-destructive">{error}</div>
        <div className="flex justify-center">
          <Button variant="ghost" size="sm" onClick={onRetry}>
            重试
          </Button>
        </div>
      </div>
    );
  return children;
}
