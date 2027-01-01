import { useState } from "react";
import { useGT, useMessages } from "gt-react";
import {
  ArrowRightIcon,
  BoxesIcon,
  CheckIcon,
  ClockIcon,
  EyeIcon,
  LayersIcon,
  RotateCcwIcon,
  XIcon,
} from "lucide-react";
import { Button } from "~/components/ui/button";
import { Popover, PopoverTrigger, PopoverPopup } from "~/components/ui/popover";
import { Textarea } from "~/components/ui/textarea";
import { Toggle } from "~/components/ui/toggle";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { fnv1a32 } from "~/lib/diffRendering";
import { formatUpcomingTimestamp } from "~/timestampFormat";
import { NotebookBroadcast } from "./NotebookBroadcast";
import { Reviews, broadcastCases, gradeReview } from "./notebookStudyLogic";
import type { NotebookCell } from "./officePreviewProtocol";

function studyIds(cells: readonly NotebookCell[], draftKeys: readonly string[]) {
  return cells.map((cell, i) => {
    if (cell.kind !== "code" || !cell.outputs.length || !cell.source.trim()) return null;
    let hash = fnv1a32(draftKeys[i]!);
    for (const output of cell.outputs) {
      hash = fnv1a32(output.text, fnv1a32(output.kind + output.text.length, hash));
      if (output.fallback) hash = fnv1a32(output.fallback, hash);
    }
    return "cell:" + hash;
  });
}

export function useNotebookStudy(
  scope: string,
  cells: readonly NotebookCell[],
  draftKeys: readonly string[],
) {
  const ids = studyIds(cells, draftKeys);
  const [saved, setSaved] = useLocalStorage("sanucode.reviews." + scope, [], Reviews);
  const current = new Set([...ids, ...broadcastCases.map((item) => item.id)]);
  const reviews = saved.filter(({ id }) => current.has(id));
  function grade(id: string, correct: boolean) {
    if (correct && !reviews.some((card) => card.id === id)) return;
    const now = Date.now();
    setSaved((old) =>
      gradeReview(
        old.filter((card) => current.has(card.id)),
        id,
        correct,
        now,
      ),
    );
  }
  function forget(id: string) {
    setSaved((old) => old.filter((card) => card.id !== id));
  }
  return { ids, reviews, grade, forget };
}

export type Study = ReturnType<typeof useNotebookStudy>;
export type Prediction = { text: string; correct?: boolean };

export function NotebookStudyBar(props: {
  study: Study;
  changed: ReadonlySet<number>;
  predictions: ReadonlyMap<string, Prediction>;
  predict: boolean;
  toggle: (value: boolean) => void;
  jump: (index: number) => void;
  retry: (index: number) => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [exercise, setExercise] = useState<number>();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const { ids, reviews, grade, forget } = props.study;
  const due = reviews.filter((card) => card.due <= now).length;
  const available = ids.flatMap((id, index) =>
    id && !props.changed.has(index) ? [{ id, index }] : [],
  );
  const remaining = available.filter(({ id }) => props.predictions.get(id)?.correct === undefined);
  const next = remaining[0];
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1 text-xs">
      {available.length > 0 ? (
        <>
          <Toggle
            size="compact"
            variant="ghost"
            pressed={props.predict}
            onPressedChange={props.toggle}
          >
            <EyeIcon />
            {gt`Predict`}
          </Toggle>
          {props.predict ? (
            <Button
              variant="ghost-muted"
              size="compact"
              disabled={!next}
              onClick={() => next && props.jump(next.index)}
              aria-label={next ? gt`Next prediction` : gt`Predictions complete`}
            >
              <span className="tabular-nums">
                {available.length - remaining.length} / {available.length}
              </span>
              {next ? <ArrowRightIcon /> : <CheckIcon />}
            </Button>
          ) : null}
        </>
      ) : null}
      <Popover
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          if (value) setExercise(undefined);
        }}
      >
        <PopoverTrigger render={<Button variant={due ? "secondary" : "ghost"} size="compact" />}>
          <LayersIcon />
          {due ? gt`Review · ${{ due }} due` : gt`Review`}
          {!due && reviews.length > 0 ? (
            <span className="text-muted-foreground">{reviews.length}</span>
          ) : null}
        </PopoverTrigger>
        <PopoverPopup width="md" padding="compact" aria-label={gt`Review cards`}>
          {exercise !== undefined ? (
            <NotebookBroadcast
              start={exercise}
              grade={grade}
              onDone={() => setExercise(undefined)}
            />
          ) : (
            <div className="grid gap-2 py-1 text-xs">
              <h3 className="font-medium text-sm">{gt`Review cards`}</h3>
              {reviews.length ? (
                <div className="max-h-64 divide-y divide-border/60 overflow-y-auto">
                  {reviews.map(({ id, due }) => {
                    const index = ids.indexOf(id);
                    const tensor = broadcastCases.findIndex((item) => item.id === id);
                    const label =
                      index >= 0
                        ? gt`Cell ${{ number: String(index + 1) }}`
                        : gt`Broadcasting · ${{ number: tensor + 1 }}`;
                    const changed = props.changed.has(index);
                    return (
                      <div className="flex items-center gap-1 py-1" key={id}>
                        <button
                          className="flex min-w-0 flex-1 cursor-pointer flex-wrap items-center justify-between gap-1 rounded px-1 py-1.5 text-left hover:bg-muted disabled:cursor-default"
                          disabled={changed}
                          onClick={() => {
                            if (tensor >= 0) setExercise(tensor);
                            else {
                              setOpen(false);
                              props.retry(index);
                            }
                          }}
                        >
                          <span className="font-medium">{label}</span>
                          <span className="text-muted-foreground">
                            {changed ? gt`Restore original cell` : <ReviewTime due={due} />}
                          </span>
                        </button>
                        <Button
                          size="icon-xs"
                          variant="ghost-muted"
                          aria-label={gt`Remove ${{ label }} from review`}
                          onClick={() => forget(id)}
                        >
                          <XIcon />
                        </Button>
                      </div>
                    );
                  })}
                </div>
              ) : null}
              <p className="text-muted-foreground leading-relaxed">
                {gt`Misses return in 10 minutes. Each correct review spaces them farther apart on this device.`}
              </p>
            </div>
          )}
        </PopoverPopup>
      </Popover>
      <Popover>
        <PopoverTrigger render={<Button variant="ghost" size="compact" />}>
          <BoxesIcon />
          {gt`Broadcasting`}
        </PopoverTrigger>
        <PopoverPopup width="md" padding="compact" aria-label={gt`Tensor broadcasting`}>
          <NotebookBroadcast start={0} grade={grade} />
        </PopoverPopup>
      </Popover>
    </div>
  );
}

function ReviewTime({ due }: { due: number }) {
  const gt = useGT();
  const m = useMessages();
  const now = Date.parse(`${useNowMinute()}:00.000Z`);
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  return due <= now
    ? gt`Due now`
    : formatUpcomingTimestamp(new Date(due).toISOString(), timestampFormat, now, undefined, m);
}

export function NotebookPrediction(props: {
  due: number | undefined;
  prediction: Prediction | undefined;
  reveal: (prediction: Prediction) => void;
  retry: () => void;
  grade: (correct: boolean) => void;
}) {
  const gt = useGT();
  const [text, setText] = useState("");
  const { prediction } = props;
  if (!prediction)
    return (
      <form
        className="flex flex-wrap items-center gap-2 border-t border-border/60 bg-muted/20 p-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (text.trim()) {
            props.reveal({ text });
            setText("");
          }
        }}
      >
        <div className="min-w-0 flex-[1_1_10rem]">
          <Textarea
            rows={1}
            size="sm"
            maxLength={2000}
            aria-label={gt`Predict the output`}
            placeholder={gt`What will this cell output?`}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }}
          />
        </div>
        <Button type="submit" size="compact" variant="outline" disabled={!text.trim()}>
          <EyeIcon />
          {gt`Reveal`}
        </Button>
      </form>
    );
  return (
    <div className="flex flex-wrap items-center gap-2 border-t border-border/60 bg-muted/20 px-3 py-2 text-xs">
      <div className="min-w-0 flex-[1_1_9rem]">
        <span className="text-muted-foreground">{gt`Your prediction`}</span>
        <pre className="max-h-28 overflow-y-auto whitespace-pre-wrap wrap-anywhere select-text">
          {prediction.text}
        </pre>
      </div>
      {prediction.correct === undefined ? (
        <div className="flex flex-wrap gap-1">
          <Button variant="outline" size="compact" onClick={() => props.grade(false)}>
            <RotateCcwIcon />
            {gt`Missed it`}
          </Button>
          <Button size="compact" onClick={() => props.grade(true)}>
            <CheckIcon />
            {gt`Got it`}
          </Button>
        </div>
      ) : (
        <>
          <span role="status" className="flex items-center gap-1 text-muted-foreground">
            {props.due !== undefined ? (
              <>
                <ClockIcon className="size-3.5" aria-label={gt`Review`} />
                <ReviewTime due={props.due} />
              </>
            ) : prediction.correct ? (
              gt`Got it`
            ) : (
              gt`Missed it`
            )}
          </span>
          <Button size="compact" variant="ghost" onClick={props.retry}>
            <RotateCcwIcon />
            {gt`Try again`}
          </Button>
        </>
      )}
    </div>
  );
}
