import type { OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts/orchestrationV2";
import type { DocumentHandle } from "virtual:document-editor";
import { create } from "zustand";

export interface WriterPassage {
  /** The passage as Writer serializes it. A review opens only on a selection that still equals this. */
  readonly markdown: string;
  /**
   * The same passage as rendered text, to find it again after its tab was closed. Empty when it
   * wasn't unique: were it deleted later, its twin would look like the passage.
   */
  readonly text: string;
}

export interface WriterRequest extends WriterPassage {
  readonly id: string;
}

const NONE: readonly WriterRequest[] = [];

/** Edits requested from chat, by document. They outlive the editor, which unmounts with its tab. */
const useRequests = create<Readonly<Record<string, readonly WriterRequest[]>>>(() => ({}));

export const useWriterRequests = (documentKey: string) =>
  useRequests((state) => state[documentKey] ?? NONE);

export function addWriterRequest(documentKey: string, passage: WriterPassage): WriterRequest {
  const request = { ...passage, id: Math.random().toString(36).slice(2, 10) };
  useRequests.setState((state) => ({
    [documentKey]: [...(state[documentKey] ?? NONE), request],
  }));
  return request;
}

export function removeWriterRequest(documentKey: string, id: string) {
  useRequests.setState((state) => ({
    [documentKey]: (state[documentKey] ?? NONE).filter((request) => request.id !== id),
  }));
}

export const quotePassage = (path: string, markdown: string) =>
  `${path}\n${markdown.replace(/^/gm, "> ")}`;

const fenceTag = (id: string) => `sanu-edit-${id}`;

/** The fence is longer than any in the passage, so code inside a replacement can't close it. */
export function replacementFence({ id, markdown }: WriterRequest) {
  const longest = Math.max(3, ...Array.from(markdown.matchAll(/`+/g), ([run]) => run.length));
  const closing = "`".repeat(longest + 1);
  return { opening: closing + fenceTag(id), closing };
}

export function parseReplacement(reply: string, id: string): string | null {
  const lines = reply.split(/\r?\n/);
  let replacement: string | null = null;
  for (let start = 0; start < lines.length; start++) {
    const opening = /^ {0,3}(`{3,}|~{3,})\s*(\S+)\s*$/.exec(lines[start]!);
    if (opening?.[2] !== fenceTag(id)) continue;
    const fence = opening[1]!;
    const end = lines.findIndex((line, index) => {
      const closing = line.trim();
      return (
        index > start &&
        closing.length >= fence.length &&
        closing === fence[0]!.repeat(closing.length)
      );
    });
    if (end === -1) break;
    replacement = lines
      .slice(start + 1, end)
      .join("\n")
      .trim();
    start = end;
  }
  return replacement || null;
}

/** The newest finished reply wins, so a follow-up such as "shorter" replaces the first proposal. */
export function findReplacement(
  items: readonly OrchestrationV2ProjectedTurnItem[],
  id: string,
): string | null {
  for (let index = items.length - 1; index >= 0; index--) {
    const item = items[index]!.item;
    if (item.type !== "assistant_message" || item.streaming || !item.text.includes(fenceTag(id)))
      continue;
    const replacement = parseReplacement(item.text, id);
    if (replacement) return replacement;
  }
  return null;
}

const editableOf = (root: HTMLElement) => root.querySelector<HTMLElement>("[contenteditable=true]");

function uniqueIndex(content: string, text: string) {
  const index = text ? content.indexOf(text) : -1;
  return index !== -1 && content.indexOf(text, index + 1) === -1 ? index : -1;
}

/** Captures the selection for WriterPassage.text. */
export function selectedUniqueText(root: HTMLElement) {
  const editable = editableOf(root);
  const selection = root.ownerDocument.getSelection();
  if (!editable || !selection?.rangeCount) return "";
  const range = selection.getRangeAt(0);
  if (!editable.contains(range.commonAncestorContainer)) return "";
  const text = range.toString();
  return uniqueIndex(editable.textContent, text) === -1 ? "" : text;
}

function rangeOfUniqueText(root: HTMLElement, text: string): Range | null {
  const from = uniqueIndex(root.textContent, text);
  if (from === -1) return null;
  const to = from + text.length;
  const range = root.ownerDocument.createRange();
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let offset = 0;
  let started = false;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.nodeValue!.length;
    if (!started && from < offset + length) {
      range.setStart(node, from - offset);
      started = true;
    }
    if (to <= offset + length) {
      range.setEnd(node, to - offset);
      return range;
    }
    offset += length;
  }
  return null;
}

/**
 * Selects the passage in the document. False when it changed, or when it appears more than once
 * and the user hasn't selected one of them.
 */
export async function selectPassage(
  handle: DocumentHandle,
  root: HTMLElement,
  { markdown, text }: WriterPassage,
): Promise<boolean> {
  if (handle.selection() === markdown) return true;
  const editable = editableOf(root);
  const range = editable && rangeOfUniqueText(editable, text);
  const selection = root.ownerDocument.getSelection();
  const view = root.ownerDocument.defaultView;
  if (!range || !selection || !view) return false;
  editable.focus({ preventScroll: true });
  selection.removeAllRanges();
  selection.addRange(range);
  range.startContainer.parentElement?.scrollIntoView({ block: "center" });
  // The editor reads a DOM selection from an event the browser delivers later.
  for (let attempt = 0; attempt < 10; attempt++) {
    await new Promise((resolve) => view.setTimeout(resolve, 16));
    if (handle.selection() === markdown) return true;
  }
  return false;
}
