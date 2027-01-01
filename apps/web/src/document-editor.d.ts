declare module "virtual:document-editor" {
  export interface Suggestion {
    update(markdown: string, activity?: string): void;
    finish(markdown: string): void;
    cancel(): void;
  }

  export interface DocumentHandle {
    /** Older private bundles predate read-only support. */
    readonly readOnly?: boolean;
    read(): string;
    selection(): string;
    rewrite(): Suggestion | null;
    insert(text: string): void;
    command(
      name: "undo" | "redo" | "heading" | "bold" | "italic" | "link" | "bulletedList" | "checklist",
    ): void;
    setVim(enabled: boolean): void;
    /**
     * The line of the Markdown file being read, from 1, and how far below the top of the view it
     * is. Older private bundles have neither this nor `goToLine`.
     */
    place?(): { line: number; offset: number };
    /** Centers the line without an `offset`. `mark` tints it until the reader moves on. */
    goToLine?(line: number, options?: { offset?: number; mark?: boolean }): void;
    destroy(options?: { discard: boolean }): string | null;
  }

  export function mountEditor(
    container: HTMLElement,
    host: {
      markdown: string;
      readOnly: boolean;
      onReadOnlyAttempt(): void;
      onChange(markdown: string): void;
      onSelection(selected: boolean): void;
      /** Vim's quote keys: `q` on the visual selection, or `<Space>q` with a motion. */
      onQuote(quote: { markdown: string; range: Range }): void;
      vim: boolean;
    },
  ): DocumentHandle | null;
}
