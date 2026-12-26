import { copyButton } from "@/web/clipboard";

/** Read a long block with the whole screen instead of a small scrolling box. */
export function viewButton(
  title: () => string,
  readText: () => string,
): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "copy-btn";
  button.textContent = "全屏";
  button.setAttribute("aria-label", "全屏查看");
  button.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    openViewer(title(), readText());
  });
  return button;
}

function openViewer(title: string, text: string): void {
  const dialog = document.createElement("dialog");
  dialog.className = "viewer";
  dialog.setAttribute("aria-label", title);
  const head = document.createElement("header");
  head.className = "viewer-head";
  const name = document.createElement("span");
  name.className = "viewer-title";
  name.textContent = title;
  const pre = document.createElement("pre");
  pre.className = "viewer-text";
  pre.textContent = text;
  const wrap = document.createElement("button");
  wrap.type = "button";
  wrap.className = "copy-btn";
  wrap.textContent = "换行";
  wrap.setAttribute("aria-label", "自动换行");
  wrap.setAttribute("aria-pressed", "false");
  wrap.addEventListener("click", () => {
    const on = pre.classList.toggle("wrapped");
    wrap.setAttribute("aria-pressed", String(on));
  });
  const close = document.createElement("button");
  close.type = "button";
  close.className = "copy-btn";
  close.textContent = "关闭";
  close.addEventListener("click", () => dialog.close());
  head.append(
    name,
    wrap,
    copyButton(() => text),
    close,
  );
  dialog.append(head, pre);
  dialog.addEventListener("close", () => dialog.remove());
  document.body.appendChild(dialog);
  dialog.showModal();
}
