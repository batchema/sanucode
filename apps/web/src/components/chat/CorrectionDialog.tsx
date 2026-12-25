import { T, useGT } from "gt-react";
import {
  ArrowLeftIcon,
  ArrowUpRightIcon,
  CheckIcon,
  ChevronRightIcon,
  DownloadIcon,
  FileCodeIcon,
  MinusIcon,
  PencilIcon,
  PlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "~/confirmDialog";
import { useOwnerWindow } from "~/lib/ownerWindow";
import { randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  type Correction,
  correctionPrompt,
  correctionSkill,
  readCorrections,
  writeCorrection,
} from "./Correction.logic";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  environmentId: string;
  projectId: string;
  initialText?: string | undefined;
  onStage: (text: string) => boolean;
}

const empty = { id: "", when: "", before: "", after: "", check: "" };

export function CorrectionDialog(props: Props) {
  const gt = useGT();
  const view = useOwnerWindow();
  const [dirty, setDirty] = useState(false);
  const storageKey =
    "sanucode.corrections.v1." + JSON.stringify([props.environmentId, props.projectId]);
  const discard = async () => {
    if (
      dirty &&
      !(await requestConfirmDialog(
        gt`Discard this unsaved correction?`,
        { variant: "destructive" },
        view,
      ))
    )
      return false;
    setDirty(false);
    return true;
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={(open) => {
        if (!open)
          void discard().then((ok) => {
            if (ok) props.onOpenChange(false);
          });
      }}
    >
      <DialogPopup {...composerFloatingLayerProps}>
        <Collection
          key={storageKey}
          storageKey={storageKey}
          initialText={props.initialText}
          onDirty={setDirty}
          onDiscard={discard}
          onStage={props.onStage}
          onClose={() => props.onOpenChange(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}

function Collection({
  storageKey,
  initialText,
  onDirty,
  onDiscard,
  onStage,
  onClose,
}: Pick<Props, "initialText" | "onStage"> & {
  storageKey: string;
  onDirty: (value: boolean) => void;
  onDiscard: () => Promise<boolean>;
  onClose: () => void;
}) {
  const gt = useGT();
  const view = useOwnerWindow();
  const [items, setItems] = useState(() => readCorrections(storageKey));
  const [query, setQuery] = useState("");
  const [original, setOriginal] = useState<Correction | null>(null);
  const [draft, setDraft] = useState<Correction | null>(() =>
    initialText ? { ...empty, before: initialText } : null,
  );
  const [preview, setPreview] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const skill = preview && original ? correctionSkill(original) : null;
  const search = query.trim().toLowerCase();
  const matches = !search
    ? items
    : items?.filter((item) =>
        [item.when, item.after, item.before, item.check].some((value) =>
          value.toLowerCase().includes(search),
        ),
      );
  const open = (item: Correction | null) => {
    setOriginal(item);
    setDraft(null);
    setPreview(false);
    setError(null);
    onDirty(false);
  };
  const update = (next: Correction | null) => {
    const result = writeCorrection(storageKey, original, next);
    if (result === "changed") {
      setItems(readCorrections(storageKey));
      setError(gt`This correction changed elsewhere. Copy your edits and reopen it.`);
    } else if (result === "unavailable") {
      setError(gt`Could not save changes on this device. Copy your edits before closing.`);
    } else {
      setItems(result);
      open(next);
      setQuery("");
    }
  };
  const download = () => {
    if (!skill) return;
    const link = view.document.createElement("a");
    const url = URL.createObjectURL(
      new Blob([skill.markdown], { type: "text/markdown;charset=utf-8" }),
    );
    link.href = url;
    link.download = "SKILL.md";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  };
  const fields = [
    { key: "when", label: gt`When to apply`, placeholder: gt`Reporting results from a benchmark` },
    { key: "before", label: gt`Original example`, placeholder: gt`The new model is faster.` },
    {
      key: "after",
      label: gt`Use instead`,
      placeholder: gt`Median latency fell from 200 ms to 120 ms.`,
    },
    {
      key: "check",
      label: gt`Acceptance check`,
      placeholder: gt`Verify both measurements use the same hardware.`,
    },
  ] as const;
  const back = () => {
    if (preview) setPreview(false);
    else if (draft)
      void onDiscard().then((ok) => {
        if (ok) open(original);
      });
    else open(null);
  };
  return (
    <>
      <DialogHeader>
        <div className="flex items-center justify-between gap-2 pe-6">
          <DialogTitle>
            {skill
              ? gt`Review skill`
              : draft
                ? original
                  ? gt`Edit correction`
                  : gt`Save correction`
                : original
                  ? gt`Reuse correction`
                  : gt`Saved corrections`}
          </DialogTitle>
          {original && !preview && !draft && (
            <div className="flex items-center">
              <Button
                variant="ghost-destructive"
                size="icon-sm"
                aria-label={gt`Remove correction`}
                title={gt`Remove correction`}
                onClick={async () => {
                  if (
                    await requestConfirmDialog(
                      gt`Remove this correction from this device?`,
                      { variant: "destructive" },
                      view,
                    )
                  )
                    update(null);
                }}
              >
                <Trash2Icon />
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                title={gt`Edit`}
                aria-label={gt`Edit`}
                onClick={() => setDraft(original)}
              >
                <PencilIcon />
              </Button>
            </div>
          )}
        </div>
        <DialogDescription>
          {skill
            ? gt`Check for private details before sharing. Save the file in this folder.`
            : gt`Corrections stay on this device, grouped by project.`}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel>
        {draft ? (
          <div className="space-y-3">
            {fields.map(({ key, label, placeholder }) => {
              const props = {
                value: draft[key],
                placeholder,
                onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
                  const next = { ...draft, [key]: event.target.value };
                  setDraft(next);
                  const base = original ?? { ...empty, before: initialText ?? "" };
                  onDirty(fields.some((field) => next[field.key] !== base[field.key]));
                },
              };
              return (
                <label key={key} className="grid min-w-0 gap-1.5">
                  <span className="text-sm font-medium">{label}</span>
                  {key === "when" ? (
                    <Input {...props} maxLength={180} />
                  ) : (
                    <Textarea {...props} rows={2} />
                  )}
                </label>
              );
            })}
          </div>
        ) : skill ? (
          <>
            <code className="block wrap-anywhere text-xs">{skill.name}/SKILL.md</code>
            <pre className="rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere select-text">
              {skill.markdown}
            </pre>
          </>
        ) : original ? (
          <dl className="space-y-4 text-sm">
            {fields.map(({ key, label }) => (
              <div key={key}>
                <dt className="mb-1 flex items-center gap-1 text-xs font-medium text-muted-foreground">
                  {key === "before" && (
                    <MinusIcon aria-hidden className="size-3.5 text-destructive-foreground" />
                  )}
                  {key === "after" && (
                    <PlusIcon aria-hidden className="size-3.5 text-success-foreground" />
                  )}
                  {label}
                </dt>
                <dd className="whitespace-pre-wrap wrap-anywhere select-text" dir="auto">
                  {original[key]}
                </dd>
              </div>
            ))}
          </dl>
        ) : !items ? (
          <p role="alert" className="text-sm text-destructive">
            <T>Could not read saved corrections.</T>
          </p>
        ) : items.length === 0 ? (
          <p className="text-sm">
            <T>
              Select part of a reply to save an example, a correction and a check for next time.
            </T>
          </p>
        ) : (
          <>
            <Input
              type="search"
              aria-label={gt`Search corrections`}
              placeholder={gt`Search corrections`}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <div className="divide-y">
              {matches?.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  className="flex w-full cursor-pointer items-center gap-3 rounded-md px-2 py-3 text-start hover:bg-accent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  onClick={() => open(item)}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium" dir="auto">
                      {item.when}
                    </span>
                    <span
                      className="mt-0.5 block truncate text-xs text-muted-foreground"
                      dir="auto"
                    >
                      {item.after}
                    </span>
                  </span>
                  <ChevronRightIcon className="size-4 text-muted-foreground rtl:rotate-180" />
                </button>
              ))}
              {matches?.length === 0 && (
                <p className="text-sm text-muted-foreground">
                  <T>No matching corrections</T>
                </p>
              )}
            </div>
          </>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        {draft || original ? (
          <Button variant="ghost" onClick={back}>
            <ArrowLeftIcon className="rtl:rotate-180" />
            {gt({ context: "button, return to previous view" })`Back`}
          </Button>
        ) : null}
        {draft ? (
          <Button
            disabled={fields.some(({ key }) => !draft[key].trim())}
            onClick={() =>
              update({ ...draft, id: draft.id || randomUUID(), when: draft.when.trim() })
            }
          >
            <CheckIcon />
            {gt`Save`}
          </Button>
        ) : skill ? (
          <Button onClick={download}>
            <DownloadIcon />
            {gt`Download SKILL.md`}
          </Button>
        ) : original ? (
          <>
            <Button variant="outline" onClick={() => setPreview(true)}>
              <FileCodeIcon />
              {gt`Export skill`}
            </Button>
            <Button
              onClick={() => {
                if (onStage(correctionPrompt(original))) onClose();
                else setError(gt`Could not add the correction to the prompt.`);
              }}
            >
              <ArrowUpRightIcon />
              {gt`Add to prompt`}
            </Button>
          </>
        ) : (
          <Button disabled={!items} onClick={() => setDraft(empty)}>
            <PlusIcon />
            {gt`New correction`}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
