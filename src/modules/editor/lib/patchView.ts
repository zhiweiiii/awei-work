import { type Extension, RangeSetBuilder } from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  lineNumbers,
  ViewPlugin,
  type ViewUpdate,
} from "@codemirror/view";

const LINE_CLASS: Record<string, string> = {
  "+": "cm-patch-add",
  "-": "cm-patch-del",
  "@": "cm-patch-hunk",
};

const lineDecorations = Object.fromEntries(
  Object.entries(LINE_CLASS).map(([sign, name]) => [
    sign,
    Decoration.line({ class: name }),
  ]),
);

function decorate(view: EditorView): DecorationSet {
  const builder = new RangeSetBuilder<Decoration>();
  let last = -1;
  for (const { from, to } of view.visibleRanges) {
    for (let pos = from; pos <= to; ) {
      const line = view.state.doc.lineAt(pos);
      const decoration = lineDecorations[line.text[0]];
      if (decoration && line.from > last)
        builder.add(line.from, line.from, decoration);
      last = line.from;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const highlight = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorate(view);
    }
    update(update: ViewUpdate) {
      if (update.docChanged || update.viewportChanged)
        this.decorations = decorate(update.view);
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

const theme = EditorView.theme({
  ".cm-patch-add": { backgroundColor: "rgba(110, 200, 120, 0.12)" },
  ".cm-patch-del": { backgroundColor: "rgba(220, 90, 90, 0.12)" },
  ".cm-patch-hunk": { color: "var(--muted-foreground)", opacity: "0.7" },
});

/** File line numbers of the new side, blank for removed lines and headers. */
function newLineNumbers(lines: string[]): { labels: string[]; last: string } {
  let next = 0;
  const labels = lines.map((line) => {
    const hunk = /^@@ -\S+ \+(\d+)/.exec(line);
    if (hunk) next = Number(hunk[1]);
    else if (line[0] === "+" || line[0] === " ") return String(next++);
    return "";
  });
  return { labels, last: String(next) };
}

export function patchView(patch: string): {
  text: string;
  extension: Extension;
} {
  const start = patch.startsWith("@@ ") ? 0 : patch.indexOf("\n@@ ") + 1;
  const text =
    start > 0 || patch.startsWith("@@ ") ? patch.slice(start).trimEnd() : "";
  const { labels, last } = newLineNumbers(text.split(/\r\n?|\n/));
  return {
    text,
    extension: [
      highlight,
      theme,
      lineNumbers({
        // Out-of-range calls only size the gutter.
        formatNumber: (line) => labels[line - 1] ?? last,
      }),
    ],
  };
}
