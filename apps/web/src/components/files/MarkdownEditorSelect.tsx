import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { FileTextIcon, PenLineIcon } from "lucide-react";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useLocalStorage } from "~/hooks/useLocalStorage";

const MarkdownEditor = Schema.Literals(["t3-viewer", "sanu-writer"]);
export type MarkdownEditor = typeof MarkdownEditor.Type;
export const DEFAULT_MARKDOWN_EDITOR = import.meta.env.SANU_DOCUMENT_EDITOR
  ? "sanu-writer"
  : "t3-viewer";

export function useMarkdownEditorPreference() {
  return useLocalStorage("sanucode.markdownEditor", DEFAULT_MARKDOWN_EDITOR, MarkdownEditor);
}

const names = { "t3-viewer": "T3 Viewer", "sanu-writer": "Sanu Writer" };

export function MarkdownEditorSelect({
  value,
  onChange,
  compact = false,
}: {
  value: MarkdownEditor;
  onChange: (editor: MarkdownEditor) => void;
  compact?: boolean;
}) {
  const gt = useGT();
  const Icon = value === "sanu-writer" ? PenLineIcon : FileTextIcon;
  return (
    <Select
      value={value}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger
        aria-label={gt`Markdown editor`}
        size={compact ? "compact" : "sm"}
        variant={compact ? "ghost" : "default"}
        className={compact ? "shrink-0" : "w-full sm:w-44"}
      >
        {compact ? <Icon /> : null}
        <SelectValue className={compact ? "hidden @[30rem]/file-bar:block" : undefined}>
          {names[value]}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup align="end" alignItemWithTrigger={false} matchTriggerWidth={!compact}>
        <SelectItem value="t3-viewer">{names["t3-viewer"]}</SelectItem>
        <SelectItem value="sanu-writer">{names["sanu-writer"]}</SelectItem>
      </SelectPopup>
    </Select>
  );
}

const WriterView = Schema.Literals(["sanu-writer", "sanu-writer-source"]);
export type WriterView = typeof WriterView.Type;
const isWriterView = Schema.is(WriterView);
const MARKDOWN = "Markdown";

/** Writer's own views of a file: its formatted text, or the Markdown it is saved as. */
export function WriterViewSwitch({
  rendered,
  onChange,
}: {
  rendered: boolean;
  onChange: (view: WriterView) => void;
}) {
  const gt = useGT();
  return (
    <ToggleGroup
      aria-label={gt`Sanu Writer view`}
      className="me-1 shrink-0"
      value={[rendered ? "sanu-writer" : "sanu-writer-source"]}
      onValueChange={([view]) => {
        if (isWriterView(view)) onChange(view);
      }}
    >
      <Toggle value="sanu-writer">
        <T context="document view with its formatting shown">Rendered</T>
      </Toggle>
      <Toggle value="sanu-writer-source">{MARKDOWN}</Toggle>
    </ToggleGroup>
  );
}
