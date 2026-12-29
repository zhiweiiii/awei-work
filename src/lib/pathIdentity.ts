export function pathIdentity(path: string): string {
  const slashed = path.replace(/\\/g, "/");
  const normalized = slashed === "/" ? slashed : slashed.replace(/\/+$/, "");
  return /^[A-Za-z]:(?:\/|$)/.test(normalized) || normalized.startsWith("//")
    ? normalized.toLowerCase()
    : normalized;
}

export function pathBasename(path: string, fallback = path): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : fallback;
}

export function joinPath(parent: string, name: string): string {
  return parent.endsWith("/") ? `${parent}${name}` : `${parent}/${name}`;
}

/** Forward slashes, no trailing one. Case is kept, unlike `pathIdentity`. */
export function normalizePath(path: string): string {
  return path.replace(/\\/g, "/").replace(/\/+$/, "");
}

export function urlTitle(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url || "preview";
  }
}
