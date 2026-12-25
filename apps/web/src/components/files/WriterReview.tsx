import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { diffWordsWithSpace } from "diff";
import { plural, useGT } from "gt-react";
import { MinusIcon, PlusIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type RefObject } from "react";
import type { DocumentHandle, Suggestion } from "virtual:document-editor";
import { Button } from "~/components/ui/button";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTimelineVisibleTurnItems } from "~/state/entities";
import { MessageCopyButton } from "../chat/MessageCopyButton";
import { FileSurfaceAction } from "./fileSurfaceChrome";
import {
  findReplacement,
  removeWriterRequest,
  selectPassage,
  type WriterRequest,
} from "./WriterSuggestions";

type Proposal = { request: WriterRequest; replacement: string };

function redlineParts(before: string, after: string) {
  // Undefined when two long passages take too long to compare; then show them whole.
  const parts = diffWordsWithSpace(before, after, { timeout: 100 }) ?? [
    { value: before, removed: true, added: false },
    { value: after, removed: false, added: true },
  ];
  let offset = 0;
  return parts.map((part) => {
    const key = offset;
    offset += part.value.length;
    return { ...part, key };
  });
}

function Redline({ before, after }: { before: string; after: string }) {
  const parts = redlineParts(before, after);
  return (
    <div className="min-h-0 space-y-1 overflow-auto text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere">
      <p className="flex items-start gap-2 text-muted-foreground">
        <MinusIcon aria-hidden className="mt-1 size-3.5 shrink-0 text-destructive" />
        <span className="min-w-0">
          {parts.map((part) =>
            part.added ? null : part.removed ? (
              <del key={part.key} className="rounded-xs bg-destructive/12">
                {part.value}
              </del>
            ) : (
              part.value
            ),
          )}
        </span>
      </p>
      <p className="flex items-start gap-2">
        <PlusIcon aria-hidden className="mt-1 size-3.5 shrink-0 text-success" />
        <span className="min-w-0">
          {parts.map((part) =>
            part.removed ? null : part.added ? (
              <ins key={part.key} className="rounded-xs bg-success/16 no-underline">
                {part.value}
              </ins>
            ) : (
              part.value
            ),
          )}
        </span>
      </p>
    </div>
  );
}

/** Edits the chat proposed for passages in this document, reviewed one at a time. */
export function WriterReview({
  requests,
  threadRef,
  documentKey,
  editor,
  container,
  blocked,
  onActiveChange,
}: {
  requests: readonly WriterRequest[];
  threadRef: ScopedThreadRef | null;
  documentKey: string;
  editor: RefObject<DocumentHandle | null>;
  container: RefObject<HTMLDivElement | null>;
  /** Document chat is rewriting. The editor holds one suggestion, and a second would replace it. */
  blocked: boolean;
  onActiveChange: (active: boolean) => void;
}) {
  const gt = useGT();
  const items = useTimelineVisibleTurnItems(threadRef);
  const ready = requests.flatMap((request): Proposal[] => {
    const replacement = findReplacement(items, request.id);
    return replacement ? [{ request, replacement }] : [];
  });
  const suggestion = useRef<Suggestion | null>(null);
  const opening = useRef(false);
  // Held while it shows in the document, so Accept applies what was reviewed and not a newer reply.
  const [shown, setShown] = useState<Proposal | null>(null);
  const [staleId, setStaleId] = useState<string | null>(null);
  const proposal = shown ?? ready[0];

  const hide = useStableCallback(() => {
    if (!suggestion.current && !opening.current) return;
    opening.current = false;
    suggestion.current?.cancel();
    suggestion.current = null;
    setShown(null);
    onActiveChange(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Escape also closes the preview when focus is inside the embedded editor
  useEffect(() => {
    const owner = container.current?.ownerDocument;
    if (!shown || !owner) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      hide();
    };
    owner.addEventListener("keydown", escape, true);
    return () => owner.removeEventListener("keydown", escape, true);
  }, [container, hide, shown]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- releases the editor's locked passage when the document closes or is replaced
  useEffect(() => hide, [hide]);

  const open = async ({ request, replacement }: Proposal) => {
    if (suggestion.current) return true;
    const handle = editor.current;
    const root = container.current;
    if (!handle || !root || blocked || opening.current) return false;
    opening.current = true;
    onActiveChange(true);
    const found = await selectPassage(handle, root, request);
    // Rejecting or closing meanwhile already gave the editor back.
    if (!opening.current) return false;
    opening.current = false;
    suggestion.current = found ? handle.rewrite() : null;
    setStaleId(suggestion.current ? null : request.id);
    if (!suggestion.current) {
      onActiveChange(false);
      return false;
    }
    suggestion.current.update(replacement, "");
    // The suggestion tracks its own passage; a lingering highlight would cover the redline.
    root.ownerDocument.getSelection()?.collapseToStart();
    setShown({ request, replacement });
    return true;
  };
  const accept = async (current: Proposal) => {
    if (!(await open(current))) return;
    const handle = editor.current;
    if (!handle || !suggestion.current) return;
    const { request, replacement } = current;
    const before = handle.read();
    suggestion.current.finish(replacement);
    // The editor ignores a finish whose suggestion has ended, so check that the text changed.
    const applied = handle.read() !== before || replacement === request.markdown;
    hide();
    if (applied) removeWriterRequest(documentKey, request.id);
    else setStaleId(request.id);
  };
  const reject = ({ request }: Proposal) => {
    hide();
    removeWriterRequest(documentKey, request.id);
  };

  if (!proposal) {
    const count = requests.length;
    return (
      <div className="flex shrink-0 items-center gap-2 border-t border-border/60 px-3 py-1 text-xs text-muted-foreground">
        <span className="min-w-0 flex-1">
          {gt`${plural(
            { count },
            {
              one: "The requested edit will appear here after you send the chat draft.",
              other: "The requested edits will appear here after you send the chat draft.",
            },
          )}`}
        </span>
        <FileSurfaceAction
          label={gt`Stop waiting`}
          onPress={() => {
            for (const request of requests) removeWriterRequest(documentKey, request.id);
          }}
        >
          <XIcon className="size-3.5" />
        </FileSurfaceAction>
      </div>
    );
  }
  const stale = staleId === proposal.request.id;
  return (
    <section
      aria-label={gt`Suggested edit`}
      className="flex max-h-[45%] shrink-0 flex-col gap-2 border-t border-border/60 bg-background p-3 text-xs"
    >
      <div className="flex items-center gap-2">
        <span className="font-medium">{gt`Suggested edit`}</span>
        {ready.length > 1 ? (
          <span className="text-muted-foreground">{gt`${{ count: ready.length }} to review`}</span>
        ) : null}
      </div>
      <Redline before={proposal.request.markdown} after={proposal.replacement} />
      {stale ? (
        <p role="alert" className="text-warning-foreground">
          {gt`This passage changed or appears more than once. Select the original text in the document and try again, or copy the suggestion.`}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center justify-end gap-1">
        {stale ? <MessageCopyButton label={gt`Copy`} text={proposal.replacement} /> : null}
        <Button
          size="xs"
          variant="ghost"
          disabled={blocked}
          aria-pressed={shown !== null}
          onClick={() => (shown ? hide() : void open(proposal))}
        >
          {shown ? gt`Hide in document` : gt`Show in document`}
        </Button>
        <Button size="xs" variant="outline" onClick={() => reject(proposal)}>
          {gt`Reject`}
        </Button>
        <Button size="xs" disabled={blocked} onClick={() => void accept(proposal)}>
          {gt`Accept`}
        </Button>
      </div>
    </section>
  );
}
