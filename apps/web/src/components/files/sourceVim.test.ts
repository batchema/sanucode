import type { Position, Range, TextEdit } from "@pierre/diffs/edit";
import { describe, expect, it } from "vite-plus/test";

import { INITIAL_VIM_STATE } from "~/composer-vim";

import type { SourceEditor } from "./ReadOnlySourcePreview";
import { handleSourceVimKeyDown, type SourceVim } from "./sourceVim";

/** An editor over lines, so positions are mapped independently of the adapter. */
function fakeEditor(start: string) {
  const offsetOf = (text: string, { line, character }: Position) =>
    text
      .split("\n")
      .slice(0, line)
      .reduce((sum, row) => sum + row.length + 1, 0) + character;
  const positionOf = (text: string, offset: number): Position => {
    const rows = text.slice(0, offset).split("\n");
    return { line: rows.length - 1, character: rows.at(-1)!.length };
  };
  let text = start.replace("|", "");
  let caret = positionOf(text, start.indexOf("|"));
  const history: { text: string; caret: Position }[] = [];
  const editor = {
    getText: () => text,
    getViewState: () => ({ selections: [{ start: caret, end: caret, direction: 0 as const }] }),
    setSelections: (selections: Range[]) => {
      caret = selections[0]!.start;
    },
    applyEdits: ([edit]: TextEdit[]) => {
      history.push({ text, caret });
      // Like Pierre, widen an edit that starts or ends inside a surrogate pair to the whole pair.
      const inPair = (offset: number) => /[\uDC00-\uDFFF]/.test(text[offset] ?? "");
      let start = offsetOf(text, edit!.range.start);
      let end = offsetOf(text, edit!.range.end);
      if (inPair(start)) start -= 1;
      if (inPair(end)) end += 1;
      text = text.slice(0, start) + edit!.newText + text.slice(end);
    },
    undo: () => {
      ({ text, caret } = history.pop() ?? { text, caret });
    },
    redo: () => {},
    setCarets: () => {},
  };
  return {
    editor: editor as unknown as SourceEditor,
    /** Types a key the way the editor would when Vim lets it through. */
    type: (key: string) => {
      const offset = offsetOf(text, caret);
      text = text.slice(0, offset) + key + text.slice(offset);
      caret = positionOf(text, offset + key.length);
    },
    show: () => {
      const offset = offsetOf(text, caret);
      return `${text.slice(0, offset)}|${text.slice(offset)}`;
    },
  };
}

function press(start: string, keys: string) {
  const { editor, type, show } = fakeEditor(start);
  const edges: string[] = [];
  const vim: SourceVim = {
    state: { current: { ...INITIAL_VIM_STATE, mode: "normal" } },
    onModeChange: () => {},
    onEdge: (direction, column) => edges.push(`${direction}@${column}`),
  };
  for (const key of keys.match(/<Esc>|[\s\S]/gu) ?? []) {
    const event = {
      key: key === "<Esc>" ? "Escape" : key,
      shiftKey: false,
      altKey: false,
      metaKey: false,
      ctrlKey: false,
      isComposing: false,
      preventDefault: () => {},
      stopPropagation: () => {},
    } as unknown as KeyboardEvent;
    if (!handleSourceVimKeyDown(editor, event, vim)) type(key);
  }
  return [show(), ...edges].join(" ");
}

describe("source vim", () => {
  it.each([
    ["|one\ntwo\nthree", "jdd", "one\n|three"],
    ["one\n|two\nthree", "yyGp", "one\ntwo\nthree\n|two"],
    ["ab\n|cd\nef", "lx", "ab\n|c\nef"],
    ["one\n|two", "ddu", "one\n|two"],
    ["|x = 1", "A2<Esc>", "x = 1|2"],
    ["def f(|a, b):", "ci(x<Esc>", "def f(|x):"],
    ["|😀😁ab", "x", "|😁ab"],
    // At the first or last line, j and k leave the document, keeping the column.
    ["one\ntw|o", "j", "one\ntw|o down@2"],
    ["o|ne\ntwo", "$k", "on|e\ntwo up@Infinity"],
    ["one\n|two", "dj", "one\n|two"],
    ["|\ntwo", "k", "|\ntwo up@0"],
  ])("%j with %j gives %j", (start, keys, expected) => {
    expect(press(start, keys)).toBe(expected);
  });
});
