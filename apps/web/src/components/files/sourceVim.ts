import type { Position } from "@pierre/diffs/edit";

import {
  applyVimSteps,
  changedRange,
  clampNormalCursor,
  type VimMode,
  type VimOutcome,
  type VimState,
  vimEscape,
  vimKey,
  vimNormalKey,
} from "~/composer-vim";

import type { SourceEditor } from "./ReadOnlySourcePreview";

/** Vim keys for Pierre's editor, driven by the composer's engine. */
export interface SourceVim {
  readonly state: { current: VimState };
  readonly onModeChange: (mode: VimMode) => void;
  /** `j` on the last line or `k` on the first, with the column to keep (Infinity after `$`). */
  readonly onEdge?: (direction: "down" | "up", column: number) => void;
}

function editorText(editor: SourceEditor) {
  return editor.getText().replaceAll("\r\n", "\n");
}

function offsetAt(text: string, position: Position) {
  let start = 0;
  for (let line = 0; line < position.line; line += 1) {
    const end = text.indexOf("\n", start);
    if (end === -1) return text.length;
    start = end + 1;
  }
  const end = text.indexOf("\n", start);
  return Math.min(start + position.character, end === -1 ? text.length : end);
}

function positionAt(text: string, offset: number): Position {
  let line = 0;
  let start = 0;
  for (
    let end = text.indexOf("\n");
    end !== -1 && end < offset;
    end = text.indexOf("\n", end + 1)
  ) {
    line += 1;
    start = end + 1;
  }
  return { line, character: offset - start };
}

function caretOffset(editor: SourceEditor, text: string) {
  const selection = editor.getViewState().selections?.at(-1);
  if (!selection) return 0;
  return offsetAt(text, selection.direction === -1 ? selection.start : selection.end);
}

function placeCaret(editor: SourceEditor, text: string, offset: number) {
  const position = positionAt(text, offset);
  editor.setSelections([{ start: position, end: position, direction: "none" }]);
}

/** Replaces the text with one edit, so each command is a single undo step. */
function replaceText(editor: SourceEditor, before: string, after: string) {
  const change = changedRange(before, after);
  editor.applyEdits([
    {
      range: { start: positionAt(before, change.from), end: positionAt(before, change.to) },
      newText: change.text,
    },
  ]);
}

/**
 * Normal mode covers the character under the caret, or one character's width on an empty line.
 * Pierre measures the character through a caret highlight; `renderSourceVimBlock` draws the rest.
 */
export function showSourceVimBlock(editor: SourceEditor, mode: VimMode | null) {
  if (mode !== "normal") {
    editor.setCarets([]);
    return;
  }
  const text = editorText(editor);
  const offset = clampNormalCursor(text, caretOffset(editor, text));
  const lineEnd = text.indexOf("\n", offset);
  const onChar = offset < (lineEnd === -1 ? text.length : lineEnd);
  const width = onChar ? ((text.codePointAt(offset) ?? 0) > 0xffff ? 2 : 1) : 0;
  const focus = positionAt(text, offset);
  const anchor = { line: focus.line, character: focus.character + width };
  // Source views type carets without metadata, but Pierre reads a color from it.
  editor.setCarets([{ anchor, focus, metadata: { color: "currentColor" } as never }]);
}

export function renderSourceVimBlock(caret: { anchor: Position; focus: Position }) {
  const block = document.createElement("span");
  if (caret.anchor.character === caret.focus.character) block.dataset.vimBlock = "";
  return block;
}

function consume(event: KeyboardEvent) {
  event.preventDefault();
  event.stopPropagation();
}

function applyOutcome(editor: SourceEditor, text: string, outcome: VimOutcome, vim: SourceVim) {
  vim.state.current = outcome.state;
  if (outcome.state.pending.length > 0) return;
  if (outcome.history) {
    if (outcome.history === "undo") editor.undo();
    else editor.redo();
    const restored = editorText(editor);
    placeCaret(editor, restored, clampNormalCursor(restored, caretOffset(editor, restored)));
    showSourceVimBlock(editor, "normal");
    return;
  }
  const next =
    outcome.steps.length > 0 ? applyVimSteps(text, outcome.steps, outcome.state.register) : text;
  if (next !== text) replaceText(editor, text, next);
  const { mode } = outcome.state;
  placeCaret(
    editor,
    next,
    mode === "normal" ? clampNormalCursor(next, outcome.cursor) : outcome.cursor,
  );
  showSourceVimBlock(editor, mode);
  if (mode === "insert") vim.onModeChange("insert");
}

/** Moves past the document's first or last line to the owner, as a notebook moves between cells. */
function crossEdge(editor: SourceEditor, direction: "down" | "up", vim: SourceVim) {
  const state = vim.state.current;
  if (!vim.onEdge || !state.pending.every((key) => /^[0-9]$/.test(key))) return false;
  const text = editorText(editor);
  const cursor = clampNormalCursor(text, caretOffset(editor, text));
  const lineStart = text.lastIndexOf("\n", cursor - 1) + 1;
  const atEdge = direction === "down" ? !text.includes("\n", cursor) : lineStart === 0;
  if (!atEdge) return false;
  vim.state.current = { ...state, pending: [] };
  vim.onEdge(direction, state.column ?? cursor - lineStart);
  return true;
}

function normalKey(editor: SourceEditor, key: string, vim: SourceVim) {
  const text = editorText(editor);
  const cursor = clampNormalCursor(text, caretOffset(editor, text));
  applyOutcome(editor, text, vimNormalKey(vim.state.current, key, text, cursor), vim);
}

/** Returns true when vim handled the key. Normal mode keeps every key that would type text. */
export function handleSourceVimKeyDown(
  editor: SourceEditor,
  event: KeyboardEvent,
  vim: SourceVim,
): boolean {
  if (event.isComposing || event.keyCode === 229) return false;
  const plain = !event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey;
  const state = vim.state.current;
  if (state.mode === "insert") {
    if (event.key !== "Escape" || !plain) return false;
    consume(event);
    const text = editorText(editor);
    const next = vimEscape(state, text, caretOffset(editor, text));
    vim.state.current = next.state;
    placeCaret(editor, text, next.cursor);
    showSourceVimBlock(editor, "normal");
    vim.onModeChange("normal");
    return true;
  }
  if (event.key === "Escape") {
    // Without a pending command, Escape keeps its usual meaning.
    if (state.pending.length === 0) return false;
    vim.state.current = { ...state, pending: [] };
    consume(event);
    return true;
  }
  if (event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey) {
    consume(event);
    return true;
  }
  if (event.key === "Enter" && plain) {
    consume(event);
    if (crossEdge(editor, "down", vim)) return true;
    // Vim's Enter moves to the first non-blank of the next line.
    normalKey(editor, "j", vim);
    if (vim.state.current.pending.length === 0) normalKey(editor, "^", vim);
    return true;
  }
  const key = vimKey(event);
  if (key === null) return false;
  consume(event);
  if ((key === "j" || key === "k") && crossEdge(editor, key === "j" ? "down" : "up", vim)) {
    return true;
  }
  normalKey(editor, key, vim);
  return true;
}
