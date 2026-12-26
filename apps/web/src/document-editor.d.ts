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
