import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import { turnItemDetailRevision } from "@t3tools/client-runtime/work-log/item-detail";
import type { NodeId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useGT } from "gt-react";
import { FlaskConicalIcon, MessagesSquareIcon, QuoteIcon, StarIcon, Undo2Icon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useQuietThreadProjection } from "~/state/entities";
import { useTurnItemDetail } from "~/state/queries";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  councilBody,
  councilDraft,
  councilReplies,
  type CouncilReply,
} from "./CouncilReview.logic";

interface CouncilReviewProps {
  readonly threadRef: ScopedThreadRef;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onStage: (text: string) => boolean;
}

export function CouncilReviewDialog(props: CouncilReviewProps) {
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogPopup {...composerFloatingLayerProps} className="max-w-5xl">
        <CouncilReview key={scopedThreadKey(props.threadRef)} {...props} />
      </DialogPopup>
    </Dialog>
  );
}

function useReplyBody(threadRef: ScopedThreadRef, reply: CouncilReply | undefined) {
  const item = reply?.item;
  const detail = useTurnItemDetail(
    reply?.text === null && item
      ? { ...threadRef, itemId: item.id, revision: turnItemDetailRevision(item) }
      : null,
  );
  const full = detail.data?.item;
  const result =
    full?.type === "subagent" && full.subagentId === reply?.id && !full.resultOmitted
      ? full.result
      : null;
  return {
    ...(reply
      ? councilBody(reply, reply.text ?? (result?.trim() ? result : null))
      : { text: null, model: null }),
    pending: detail.isPending,
    retry: detail.error ? detail.refresh : null,
  };
}

function CouncilReview({ threadRef, onStage, onOpenChange }: CouncilReviewProps) {
  const gt = useGT();
  const projection = useQuietThreadProjection(threadRef)?.projection;
  const replies = projection ? councilReplies(projection, threadRef.threadId) : [];
  const [blind, setBlind] = useState(true);
  const [preferred, setPreferred] = useState<NodeId | null>(null);
  const [leftId, setLeftId] = useState(replies.at(-2)?.id ?? replies.at(-1)?.id);
  const [rightId, setRightId] = useState(replies.at(-1)?.id);
  const [excerpts, setExcerpts] = useState<Record<NodeId, string>>({});
  const [busy, setBusy] = useState(false);
  const left =
    replies.find((reply) => reply.id === leftId) ??
    replies.find((reply) => reply.id !== rightId) ??
    replies[0];
  const right =
    replies.find((reply) => reply.id === rightId && reply.id !== left?.id) ??
    replies.find((reply) => reply.id !== left?.id);
  const leftBody = useReplyBody(threadRef, left);
  const rightBody = useReplyBody(threadRef, right);
  const panes = [
    { reply: left, body: leftBody, other: right },
    { reply: right, body: rightBody, other: left },
  ];
  const labels = replies.map((reply, index) => {
    const name = gt`Reply ${{ number: index + 1 }}`;
    const model = panes.find((pane) => pane.reply?.id === reply.id)?.body.model ?? reply.model;
    return {
      id: reply.id,
      name: blind ? name : [name, model, reply.title].filter(Boolean).join(" · "),
    };
  });
  const passages = panes.flatMap(({ reply, body }) => {
    if (!reply || !body.text) return [];
    const excerpt = excerpts[reply.id];
    const name = `Reply ${replies.indexOf(reply) + 1}`;
    return [
      {
        label: blind ? name : `${name} (${body.model})`,
        text: excerpt && body.text.includes(excerpt) ? excerpt : body.text,
        preferred: preferred === reply.id,
      },
    ];
  });
  const ready = passages.length === (right ? 2 : 1);
  function stage(action: "rebuttal" | "experiment") {
    if (onStage(councilDraft(action, passages))) onOpenChange(false);
    else setBusy(true);
  }

  return (
    <>
      <DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-3 pe-8">
          <DialogTitle>{gt`Council review`}</DialogTitle>
          {left && (
            <Label>
              <Switch size="sm" checked={blind} onCheckedChange={setBlind} />
              {gt`Blind judging`}
            </Label>
          )}
        </div>
        <DialogDescription>
          {!projection
            ? gt`Loading replies…`
            : !left
              ? gt`When delegated agents finish, their replies will appear here.`
              : gt`Select an excerpt or use the full reply. You can edit the draft before sending.`}
        </DialogDescription>
      </DialogHeader>
      {left && (
        <>
          <div className="min-h-0 overflow-y-auto px-6 pb-5">
            <div className={right ? "grid gap-4 sm:grid-cols-2" : undefined}>
              {panes.map(
                ({ reply, body, other }) =>
                  reply && (
                    <ReplyPane
                      key={reply.id}
                      reply={reply}
                      body={body}
                      labels={labels}
                      otherId={other?.id}
                      onChoose={(id) => {
                        setLeftId(reply === left ? id : left?.id);
                        setRightId(reply === right ? id : right?.id);
                      }}
                      preferred={preferred === reply.id}
                      onPrefer={() => setPreferred(preferred === reply.id ? null : reply.id)}
                      excerpt={excerpts[reply.id]}
                      onExcerpt={(text) => setExcerpts({ ...excerpts, [reply.id]: text })}
                    />
                  ),
              )}
            </div>
          </div>
          {busy && (
            <p
              role="alert"
              className="px-6 py-3 text-sm text-destructive-foreground"
            >{gt`The composer is busy. Try again when it’s ready.`}</p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={!ready} onClick={() => stage("rebuttal")}>
              <MessagesSquareIcon />
              {gt`Draft a rebuttal`}
            </Button>
            <Button disabled={!ready || !right} onClick={() => stage("experiment")}>
              <FlaskConicalIcon />
              {gt`Draft a deciding experiment`}
            </Button>
          </DialogFooter>
        </>
      )}
    </>
  );
}

function ReplyPane(props: {
  readonly reply: CouncilReply;
  readonly body: ReturnType<typeof useReplyBody>;
  readonly labels: readonly { id: NodeId; name: string }[];
  readonly otherId: NodeId | undefined;
  readonly onChoose: (id: NodeId) => void;
  readonly preferred: boolean;
  readonly onPrefer: () => void;
  readonly excerpt: string | undefined;
  readonly onExcerpt: (text: string) => void;
}) {
  const gt = useGT();
  const { reply, body, labels, preferred } = props;
  const excerpt = props.excerpt && body.text?.includes(props.excerpt) ? props.excerpt : null;
  const label = labels.find((entry) => entry.id === reply.id)?.name;
  const ref = useRef<HTMLDivElement>(null);
  const [selection, setSelection] = useState("");
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Track keyboard, pointer and touch selections inside this reply's document.
  useEffect(() => {
    const container = ref.current;
    if (!container) return;
    const doc = container.ownerDocument;
    function update() {
      const selected = doc.getSelection();
      const range = selected?.rangeCount ? selected.getRangeAt(0) : null;
      setSelection(
        range && container?.contains(range.commonAncestorContainer) ? range.toString() : "",
      );
    }
    doc.addEventListener("selectionchange", update);
    return () => doc.removeEventListener("selectionchange", update);
  }, []);

  return (
    <section
      aria-label={label}
      className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-background"
    >
      <div className="flex min-w-0 items-center gap-2 border-b px-3 py-2">
        <div className="min-w-0 flex-1">
          {labels.length > 2 ? (
            <Select value={reply.id} onValueChange={(value) => value && props.onChoose(value)}>
              <SelectTrigger size="sm" aria-label={gt`Choose reply`}>
                <SelectValue>{label}</SelectValue>
              </SelectTrigger>
              <SelectPopup {...composerFloatingLayerProps}>
                {labels.map(({ id, name }) => (
                  <SelectItem key={id} value={id} disabled={id === props.otherId}>
                    <span className="block max-w-80 truncate">{name}</span>
                  </SelectItem>
                ))}
              </SelectPopup>
            </Select>
          ) : (
            <h3 className="text-sm font-medium wrap-anywhere">{label}</h3>
          )}
        </div>
        <Button
          variant={preferred ? "secondary" : "ghost-muted"}
          size="compact"
          aria-pressed={preferred}
          onClick={props.onPrefer}
          disabled={!body.text}
        >
          <StarIcon className={preferred ? "fill-current" : undefined} />
          {preferred ? gt`Preferred` : gt`Prefer`}
        </Button>
      </div>
      <div className="h-[clamp(10rem,42dvh,34rem)] overflow-y-auto overscroll-contain p-4 max-sm:h-44">
        <div
          ref={ref}
          className="select-text text-sm leading-relaxed whitespace-pre-wrap wrap-anywhere"
          dir="auto"
        >
          {excerpt ?? body.text}
        </div>
        {!body.text && (
          <div role="status" className="space-y-3 text-sm text-muted-foreground">
            <p>{body.pending ? gt`Loading full reply…` : gt`The full reply is unavailable.`}</p>
            {body.retry && (
              <Button size="sm" variant="outline" onClick={body.retry}>{gt`Retry`}</Button>
            )}
          </div>
        )}
      </div>
      <div className="flex items-center justify-between gap-2 border-t bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
        <span>{body.text && (excerpt ? gt`Excerpt` : gt`Full reply`)}</span>
        {excerpt ? (
          <Button variant="ghost" size="compact" onClick={() => props.onExcerpt("")}>
            <Undo2Icon />
            {gt`Use full reply`}
          </Button>
        ) : (
          <Button
            variant="outline"
            size="compact"
            disabled={!selection.trim() || !body.text?.includes(selection)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => props.onExcerpt(selection)}
          >
            <QuoteIcon />
            {gt`Use selection`}
          </Button>
        )}
      </div>
    </section>
  );
}
