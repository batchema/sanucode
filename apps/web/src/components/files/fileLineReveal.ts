interface LineGeometry {
  readonly top: number;
  readonly height: number;
}

interface FileLineScrollInput {
  readonly scrollTop: number;
  readonly scrollHeight: number;
  readonly viewportTop: number;
  readonly viewportHeight: number;
  readonly fileTop: number;
  readonly estimatedLine: LineGeometry;
  readonly renderedLine?: LineGeometry;
  /** How far below the top of the view the line goes; centered without one. */
  readonly offset?: number | null;
}

export function resolveFileLineScrollTop(input: FileLineScrollInput): number {
  const lineTop =
    input.renderedLine === undefined
      ? input.fileTop + input.estimatedLine.top
      : input.scrollTop + input.renderedLine.top - input.viewportTop;
  const lineHeight = input.renderedLine?.height ?? input.estimatedLine.height;
  const space = Math.max(0, input.viewportHeight - lineHeight);
  const offset = Math.min(Math.max(input.offset ?? space / 2, 0), space);
  return Math.min(
    Math.max(0, lineTop - offset),
    Math.max(0, input.scrollHeight - input.viewportHeight),
  );
}

/**
 * The line being read in a source view and how far below the top of the view it is: the first of
 * `preferred` on screen, or else the line at the top.
 */
export function readSourcePlace(
  root: ParentNode,
  scrollContainer: HTMLElement,
  preferred: ReadonlyArray<number | null>,
): { line: number; offset: number } | null {
  const { clientHeight, scrollTop } = scrollContainer;
  if (clientHeight === 0) return null;
  const viewportTop = scrollContainer.getBoundingClientRect().top;
  for (const line of preferred) {
    const row = line === null ? null : root.querySelector(`[data-line="${line}"]`);
    if (line === null || !row) continue;
    const offset = row.getBoundingClientRect().top - viewportTop;
    if (offset >= 0 && offset < clientHeight) return { line, offset };
  }
  if (scrollTop <= 0) return { line: 1, offset: 0 };
  for (const row of root.querySelectorAll("[data-line]")) {
    const rect = row.getBoundingClientRect();
    if (rect.bottom > viewportTop + 1) {
      return { line: Number(row.getAttribute("data-line")), offset: rect.top - viewportTop };
    }
  }
  return null;
}
