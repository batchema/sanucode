import { part, plural, useGT } from "gt-react";
import {
  CalculatorIcon,
  ChevronRightIcon,
  Link2Icon,
  Trash2Icon,
  TriangleAlertIcon,
  XIcon,
} from "lucide-react";
import * as Schema from "effect/Schema";
import { useDeferredValue, useId, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button, InlineButton } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";
import { toastManager } from "~/components/ui/toast";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { cn } from "~/lib/utils";

import {
  isClaimMissing,
  MAX_CLAIM_LENGTH,
  numberLetter,
  plainPhrase,
  quotedNumbers,
  sourceFlag,
  sourceKey,
  type EvidenceQuote,
  type QuotedNumber,
} from "./EvidenceLedger.logic";
import type { Evidence } from "./EvidenceSession";
import { EvidenceWhatIf } from "./EvidenceWhatIf";

const LETTERS = 26;

function IconAction(props: {
  label: string;
  pressed?: boolean;
  destructive?: boolean;
  /** Keeps the draft's selection, which a focus change would drop. */
  keepSelection?: boolean;
  onPress: () => void;
  children: React.ReactNode;
}) {
  return (
    <SharedTooltipTrigger
      render={
        <Button
          size="icon-xs"
          variant={props.destructive ? "ghost-destructive" : "ghost-muted"}
          aria-label={props.label}
          aria-pressed={props.pressed}
          data-pressed={props.pressed ? "" : undefined}
          onMouseDown={props.keepSelection ? (event) => event.preventDefault() : undefined}
          onClick={props.onPress}
        >
          {props.children}
        </Button>
      }
      label={props.label}
    />
  );
}

function QuoteText({ text, numbers }: { text: string; numbers: readonly QuotedNumber[] }) {
  return numbers.length === 0
    ? text
    : numbers.map((number, index) => (
        <span key={number.start}>
          {text.slice(numbers[index - 1]?.end ?? 0, number.start)}
          <mark className="rounded-xs bg-primary/10 px-0.5 text-foreground">
            {text.slice(number.start, number.end)}
            <sup className="ml-0.5 font-mono text-3xs font-semibold text-primary select-none">
              {numberLetter(index)}
            </sup>
          </mark>
          {index === numbers.length - 1 ? text.slice(number.end) : null}
        </span>
      ));
}

function EvidenceRow(props: {
  quote: EvidenceQuote;
  evidence: Evidence;
  plainDraft: string | null;
  readDraftSelection: (() => string) | undefined;
  onOpenSource: ((path: string, page?: number) => void) | undefined;
}) {
  const { quote, evidence, plainDraft, readDraftSelection, onOpenSource } = props;
  const { source, pages, text, claims } = quote;
  const gt = useGT();
  const [phrase, setPhrase] = useState<string | null>(null);
  const [trying, setTrying] = useState(false);
  const [expanded, setExpanded] = useState(false);

  const flag = sourceFlag(source, evidence.revisions);
  const numbers = quotedNumbers(text).slice(0, LETTERS);
  const long = text.length > 280 || text.split("\n").length > 3;
  const name = source.path.split(/[\\/]/).at(-1) || source.path;
  const first = pages[0];
  const last = pages.at(-1);

  const link = (claim: string) => {
    const trimmed = claim.replace(/\s+/g, " ").trim();
    if (!plainPhrase(trimmed)) return;
    if (trimmed.length > MAX_CLAIM_LENGTH) {
      toastManager.add({ type: "warning", title: gt`Select a shorter phrase to link.` });
      return;
    }
    const added = evidence.patch(quote.id, (current) =>
      current.claims.includes(trimmed)
        ? current
        : { ...current, claims: [...current.claims, trimmed] },
    );
    if (added) setPhrase(null);
  };

  return (
    <li className="px-3 py-2.5">
      <div className="flex min-h-6 items-center gap-1.5 text-xs">
        <span className="flex min-w-0 flex-1 flex-wrap items-center gap-x-1.5 gap-y-0.5">
          {source.kind === "workspace" && onOpenSource ? (
            <SharedTooltipTrigger
              render={
                <InlineButton
                  className="min-w-0 shrink"
                  onClick={() => onOpenSource(source.path, first ? Number(first) : undefined)}
                >
                  <span className="truncate">{name}</span>
                </InlineButton>
              }
              label={source.path}
            />
          ) : (
            <SharedTooltipTrigger
              render={<span className="min-w-0 truncate font-medium">{name}</span>}
              label={source.path}
            />
          )}
          {first !== undefined ? (
            <span className="text-muted-foreground tabular-nums">
              {first === last ? gt`p. ${{ first }}` : gt`pp. ${{ first }}–${{ last: last ?? "" }}`}
            </span>
          ) : null}
          {flag ? (
            <Badge variant="warning">
              <TriangleAlertIcon aria-hidden="true" />
              {flag === "missing" ? gt`Source not found` : gt`Source modified`}
            </Badge>
          ) : null}
          {flag === "changed" ? (
            <InlineButton
              tone="muted"
              onClick={() => {
                const revision = evidence.revisions.get(sourceKey(source));
                if (revision === undefined || revision === "missing") return;
                evidence.patch(quote.id, (current) => ({
                  ...current,
                  source: { ...current.source, revision },
                }));
              }}
            >
              {gt`Mark as checked`}
            </InlineButton>
          ) : null}
        </span>
        <span className="flex shrink-0 items-center">
          {numbers.length > 0 ? (
            <IconAction
              label={gt`Try other numbers`}
              pressed={trying}
              onPress={() => setTrying(!trying)}
            >
              <CalculatorIcon />
            </IconAction>
          ) : null}
          <IconAction
            label={gt`Link to a claim`}
            pressed={phrase !== null}
            keepSelection
            onPress={() => {
              const selected = readDraftSelection?.() ?? "";
              if (selected.trim()) link(selected);
              else setPhrase(phrase === null ? "" : null);
            }}
          >
            <Link2Icon />
          </IconAction>
          <IconAction label={gt`Remove quote`} destructive onPress={() => evidence.remove(quote)}>
            <Trash2Icon />
          </IconAction>
        </span>
      </div>

      <blockquote
        className={cn(
          "mt-0.5 text-sm leading-relaxed whitespace-pre-line wrap-anywhere",
          long && !expanded && !trying && "line-clamp-3",
        )}
      >
        “<QuoteText text={text} numbers={trying ? numbers : []} />”
      </blockquote>
      {long && !trying ? (
        <div className="mt-0.5 text-xs">
          <InlineButton
            tone="muted"
            aria-expanded={expanded}
            onClick={() => setExpanded(!expanded)}
          >
            {expanded ? gt`Show less` : gt`Show full quote`}
          </InlineButton>
        </div>
      ) : null}
      {trying ? <EvidenceWhatIf numbers={numbers} /> : null}

      {claims.length > 0 ? (
        <ul aria-label={gt`Linked claims`} className="mt-1.5 flex flex-col gap-0.5">
          {claims.map((claim) => {
            const missing = isClaimMissing(claim, plainDraft);
            const label = plainPhrase(claim);
            return (
              <li key={claim} className="flex min-w-0 items-center gap-1.5 text-xs">
                <Link2Icon
                  aria-hidden="true"
                  className={cn(
                    "size-3 shrink-0",
                    missing ? "text-warning-foreground" : "text-muted-foreground",
                  )}
                />
                <SharedTooltipTrigger
                  render={
                    <span className={cn("min-w-0 truncate", missing && "text-muted-foreground")}>
                      {label}
                    </span>
                  }
                  label={label}
                />
                {missing ? <Badge variant="warning">{gt`Not in draft`}</Badge> : null}
                <Button
                  size="icon-micro"
                  variant="ghost-muted"
                  aria-label={gt`Unlink “${{ label }}”`}
                  onClick={() =>
                    evidence.patch(quote.id, (current) => ({
                      ...current,
                      claims: current.claims.filter((item) => item !== claim),
                    }))
                  }
                >
                  <XIcon />
                </Button>
              </li>
            );
          })}
        </ul>
      ) : null}
      {phrase !== null ? (
        <form
          className="mt-1.5 flex items-center gap-1"
          onSubmit={(event) => {
            event.preventDefault();
            link(phrase);
          }}
        >
          <Input
            autoFocus
            size="compact"
            value={phrase}
            maxLength={MAX_CLAIM_LENGTH}
            aria-label={gt`Phrase from the draft`}
            placeholder={gt`Paste the phrase this supports`}
            onChange={(event) => setPhrase(event.currentTarget.value)}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || event.nativeEvent.isComposing) return;
              event.preventDefault();
              event.stopPropagation();
              setPhrase(null);
            }}
          />
          <Button type="submit" size="compact" variant="outline" disabled={!plainPhrase(phrase)}>
            {gt({ context: "verb, connects a quote to a claim" })`Link`}
          </Button>
        </form>
      ) : null}
    </li>
  );
}

/** A collapsible bar at the foot of a draft listing the quotes that support it. */
export function EvidenceLedger(props: {
  evidence: Evidence;
  /** The whole draft, or null while it's loading or truncated. */
  draftText: string | null;
  /** The text selected in the draft, or "". */
  readDraftSelection?: (() => string) | undefined;
  onOpenSource?: ((path: string, page?: number) => void) | undefined;
  /** Whether a reference is open, which is when a passage can be saved. */
  canSave: boolean;
}) {
  const { evidence, canSave } = props;
  const { quotes, revisions } = evidence;
  const gt = useGT();
  const listId = useId();
  const [open, setOpen] = useLocalStorage("sanucode.evidence-open", false, Schema.Boolean);
  const [reviewing, setReviewing] = useState(false);
  const draftText = useDeferredValue(props.draftText);
  const plainDraft = draftText === null || quotes.length === 0 ? null : plainPhrase(draftText);

  if (!evidence.enabled || (quotes.length === 0 && !canSave)) return null;

  const flagged = quotes.filter(
    ({ source, claims }) =>
      sourceFlag(source, revisions) !== null ||
      claims.some((claim) => isClaimMissing(claim, plainDraft)),
  );
  const filtering = reviewing && flagged.length > 0;
  const shown = filtering ? flagged : quotes;
  const count = flagged.length;

  return (
    <section
      aria-label={gt`Evidence`}
      className="flex max-h-[45%] shrink-0 flex-col border-t border-border/60 bg-background"
    >
      <div className="flex h-9 shrink-0 items-center gap-1 px-1.5">
        <Button
          size="xs"
          variant="ghost"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          onClick={() => setOpen(!open)}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              "transition-transform motion-reduce:transition-none",
              open && "rotate-90",
            )}
          />
          {gt`Evidence`}
          <span className="text-muted-foreground tabular-nums">{quotes.length}</span>
        </Button>
        {count > 0 ? (
          <Button
            size="xs"
            variant={filtering && open ? "warning-outline" : "ghost-warning"}
            aria-pressed={filtering && open}
            onClick={() => {
              setReviewing(!open || !filtering);
              setOpen(true);
            }}
          >
            <TriangleAlertIcon aria-hidden="true" />
            {gt`${plural({ count }, { one: part`${{ count }} to review`, other: part`${{ count }} to review` })}`}
          </Button>
        ) : null}
      </div>
      {open ? (
        <div id={listId} className="min-h-0 overflow-y-auto border-t border-border/60">
          {quotes.length === 0 ? (
            <p className="px-3 py-4 text-xs text-muted-foreground">
              {gt`Select a passage in the reference, then choose Save as evidence.`}
            </p>
          ) : (
            <ul className="divide-y divide-border/60">
              {shown.map((quote) => (
                <EvidenceRow
                  key={quote.id}
                  quote={quote}
                  evidence={evidence}
                  plainDraft={plainDraft}
                  readDraftSelection={props.readDraftSelection}
                  onOpenSource={props.onOpenSource}
                />
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </section>
  );
}
