let refresh: (() => Promise<void>) | undefined;

export function registerWebUsageRefresh(callback: () => Promise<void>) {
  refresh = callback;
  return () => {
    if (refresh === callback) refresh = undefined;
  };
}

export function refreshWebUsage(): Promise<void> {
  if (!refresh) return Promise.reject(new Error("用量面板尚未准备好"));
  return refresh();
}
