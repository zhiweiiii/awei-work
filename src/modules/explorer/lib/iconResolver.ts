import { EXT_TO_LANGUAGE_ID } from "@/modules/explorer/lib/constants";
import * as fileIconsMod from "@/modules/explorer/lib/fileIcons";
import * as folderIconsMod from "@/modules/explorer/lib/folderIcons";

const catFileNames = fileIconsMod.fileNames as Record<string, string>;
const catFileExtensions = fileIconsMod.fileExtensions as Record<string, string>;
const catLanguageIds = fileIconsMod.languageIds as Record<string, string>;
const catFolderNames = folderIconsMod.folderNames as Record<string, string>;

const loaded = new Map<string, HTMLImageElement>();

/**
 * Each icon is its own file, written by the `fileIcons` plugin in
 * vite.config.ts and read the first time it is needed. Holding on to the image
 * keeps it decoded, so rows recycled by a virtual list do not flicker.
 *
 * Catppuccin's manifest emits names like `folder_src`, but the iconify export
 * normalizes everything to hyphenated slugs.
 */
function iconUrl(name: string): string {
  const url = `/file-icons/${name.replace(/_/g, "-")}.svg`;
  if (!loaded.has(url)) {
    const image = new Image();
    image.src = url;
    loaded.set(url, image);
  }
  return url;
}

function extOf(name: string): string {
  const lower = name.toLowerCase();
  const dot = lower.indexOf(".");
  if (dot === -1 || dot === lower.length - 1) return "";
  return lower.slice(dot + 1);
}

export function fileIconUrl(name: string): string {
  const lower = name.toLowerCase();

  const byName = catFileNames[lower];
  if (byName) return iconUrl(byName);

  let ext = extOf(lower);
  while (ext) {
    const iconName = catFileExtensions[ext];
    if (iconName) return iconUrl(iconName);
    const langId: string | undefined = Object.getOwnPropertyDescriptor(
      EXT_TO_LANGUAGE_ID,
      ext,
    )?.value;
    if (langId) {
      const iconByLang = catLanguageIds[langId];
      if (iconByLang) return iconUrl(iconByLang);
    }
    const nextDot = ext.indexOf(".");
    if (nextDot === -1) break;
    ext = ext.slice(nextDot + 1);
  }

  return iconUrl("file");
}

export function folderIconUrl(name: string, expanded: boolean): string {
  const lower = name.toLowerCase();

  const icon = catFolderNames[lower] ?? "folder";
  return iconUrl(expanded ? `${icon}-open` : icon);
}
