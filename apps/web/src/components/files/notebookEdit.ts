import { FILE_TEXT_PREVIEW_MAX_BYTES } from "@t3tools/shared/filePreview";
import type { NotebookResult } from "@t3tools/contracts/project";
import type { NotebookCell } from "./officePreviewProtocol";

type Run = Extract<NotebookResult, { action: "run" }>;

function parse(contents: string) {
  try {
    return JSON.parse(contents);
  } catch {
    return null;
  }
}

export function matchesNotebookCell(contents: string, index: number, expected: NotebookCell) {
  const cell = parse(contents)?.cells?.[index];
  return (
    cell &&
    cell.id === expected.id &&
    cell.cell_type === expected.kind &&
    (Array.isArray(cell.source) ? cell.source.join("") : cell.source) === expected.source
  );
}

export function updateNotebookCell(
  contents: string,
  index: number,
  expected: NotebookCell,
  change: string | Run,
) {
  // Edit the original document, since the display model omits metadata and alternative output formats.
  const document = parse(contents);
  const cell = document?.cells?.[index];
  if (!cell || cell.id !== expected.id || cell.cell_type !== expected.kind) return null;
  const list = Array.isArray(cell.source);
  if (typeof change === "string") {
    if (change.length > 256_000) return "oversize";
    cell.source = list ? (change.match(/[^\n]*\n|[^\n]+$/g) ?? []) : change;
  } else {
    if ((list ? cell.source.join("") : cell.source) !== expected.source) return null;
    cell.outputs = change.outputs;
    cell.execution_count = change.execution_count;
  }
  const indent = contents.match(/\n([ \t]+)"/)?.[1] ?? "";
  const next = JSON.stringify(document, null, indent) + (contents.endsWith("\n") ? "\n" : "");
  return new TextEncoder().encode(next).length <= FILE_TEXT_PREVIEW_MAX_BYTES ? next : "oversize";
}
