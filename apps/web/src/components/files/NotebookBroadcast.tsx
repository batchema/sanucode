import { useGT } from "gt-react";
import { ArrowRightIcon, CheckIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useState } from "react";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { broadcastCases } from "./notebookStudyLogic";

export function NotebookBroadcast(props: {
  start: number;
  grade: (id: string, correct: boolean) => void;
  onDone?: () => void;
}) {
  const gt = useGT();
  const [index, setIndex] = useState(props.start);
  const [answer, setAnswer] = useState<number>();
  const { axes, id, choices, conflict, correct } = broadcastCases[index]!;
  const revealed = answer !== undefined;
  const last = index === broadcastCases.length - 1;
  return (
    <div className="grid gap-3 text-xs">
      <div className="flex items-center justify-between gap-2">
        <h3 className="font-medium text-sm">{gt`Tensor broadcasting`}</h3>
        <span className="text-muted-foreground tabular-nums">
          {index + 1} / {broadcastCases.length}
        </span>
      </div>
      <p>{gt`What shape does A + B produce?`}</p>
      <div className="flex justify-center gap-1.5 rounded-lg bg-muted/40 p-3 font-mono text-sm">
        <div className="grid auto-rows-7 items-center pr-2 text-muted-foreground">
          <span>A</span>
          <span>B</span>
          <span>A + B</span>
        </div>
        {axes.map(({ axis, a, b, result }) => (
          <div
            key={axis}
            className={cn(
              "grid w-8 auto-rows-7 items-center rounded text-center",
              revealed && result === null && "bg-destructive/10 text-destructive-foreground",
              revealed && result !== null && a !== b && "bg-primary/10 text-primary",
            )}
          >
            <span>{a ?? "·"}</span>
            <span>{b ?? "·"}</span>
            <span className="border-t border-border font-semibold">
              {revealed ? (result ?? "×") : "?"}
            </span>
          </div>
        ))}
      </div>
      <div className="flex flex-wrap gap-1.5">
        {choices.map((shape, i) => (
          <Button
            key={shape?.join() ?? "incompatible"}
            size="compact"
            variant={revealed && correct === i ? "default" : "outline"}
            disabled={revealed && correct !== i}
            aria-disabled={revealed}
            onClick={() => {
              if (revealed) return;
              setAnswer(i);
              props.grade(id, i === correct);
            }}
          >
            {revealed && correct === i ? <CheckIcon /> : answer === i ? <XIcon /> : null}
            {shape ? <code>({shape.join(", ")})</code> : gt`Incompatible`}
          </Button>
        ))}
      </div>
      {revealed ? (
        <>
          <div role="status" className="space-y-1 leading-relaxed">
            <p className="font-medium">
              {answer === correct ? gt`Correct` : gt`Not quite. Try this case again in Review.`}
            </p>
            <p className="text-muted-foreground">
              {conflict
                ? gt`Axis ${{ axis: conflict.axis }} pairs ${{ a: conflict.a }} with ${{ b: conflict.b }}. Neither is 1, so they cannot broadcast.`
                : gt`Read from the right. Equal sizes stay the same. A missing axis or a 1 takes the other size.`}
            </p>
          </div>
          <div className="flex justify-end">
            <Button
              size="compact"
              onClick={() => {
                if (props.onDone) return props.onDone();
                setIndex(last ? 0 : index + 1);
                setAnswer(undefined);
              }}
            >
              {props.onDone ? gt`Back to review` : last ? gt`Start over` : gt`Next case`}
              {last && !props.onDone ? <RotateCcwIcon /> : <ArrowRightIcon />}
            </Button>
          </div>
        </>
      ) : (
        <p className="text-muted-foreground">{gt`A dot marks a missing axis. Start from the right.`}</p>
      )}
    </div>
  );
}
