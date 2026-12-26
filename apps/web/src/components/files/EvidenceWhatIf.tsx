import { useGT } from "gt-react";
import { RotateCcwIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { useFormattingLocale } from "~/i18n/I18nProvider";
import { cn } from "~/lib/utils";

import {
  evaluateFormula,
  formulaNumbers,
  numberLetter,
  parseAmount,
  type QuotedNumber,
} from "./EvidenceLedger.logic";

/** Tries other values for a quote's numbers. Nothing here is saved, so the quote stays as cited. */
export function EvidenceWhatIf({ numbers }: { numbers: readonly QuotedNumber[] }) {
  const gt = useGT();
  const locale = useFormattingLocale();
  const [formula, setFormula] = useState(numbers.length > 1 ? "A ÷ B" : "A");
  const [edits, setEdits] = useState<Readonly<Record<number, string | undefined>>>({});

  const used = formulaNumbers(formula).filter((index) => index < numbers.length);
  const quoted = numbers.map(({ amount, scale }) => parseAmount(amount) * scale);
  const tried = numbers.map(({ scale }, index) =>
    edits[index] === undefined ? quoted[index]! : parseAmount(edits[index]) * scale,
  );
  const before = evaluateFormula(formula, quoted);
  const after = evaluateFormula(formula, tried);
  const changed = used.some((index) => edits[index] !== undefined);

  const format = (value: number) => {
    if (!Number.isFinite(value)) return gt`No result`;
    const number = new Intl.NumberFormat(
      locale,
      Math.abs(value) >= 1 ? { maximumFractionDigits: 4 } : { maximumSignificantDigits: 4 },
    ).format(value);
    const isShare =
      Math.abs(value) < 10 &&
      (/[/÷%]/.test(formula) || used.some((index) => numbers[index]!.scale === 0.01));
    if (!isShare) return number;
    const percent = new Intl.NumberFormat(locale, {
      style: "percent",
      maximumFractionDigits: 2,
    }).format(value);
    return `${number} (${percent})`;
  };
  const difference = after - before;
  const signed = new Intl.NumberFormat(locale, {
    style: "percent",
    signDisplay: "exceptZero",
    maximumFractionDigits: 1,
  });
  const presets =
    numbers.length > 1
      ? [
          { formula: "A + B", label: gt`Sum` },
          { formula: "A − B", label: gt`Difference` },
          { formula: "A ÷ B", label: gt`Ratio` },
          { formula: "(B − A) ÷ A", label: gt`% change` },
        ]
      : [];

  return (
    <div
      role="group"
      aria-label={gt`What if`}
      className="mt-2 flex flex-col gap-2 rounded-lg bg-muted/40 p-2"
    >
      <div className="flex flex-wrap items-center gap-1">
        <div className="w-36">
          <Input
            size="compact"
            font="mono"
            value={formula}
            maxLength={80}
            spellCheck={false}
            autoComplete="off"
            aria-label={gt`Formula`}
            aria-invalid={Number.isNaN(before) || undefined}
            onChange={(event) => setFormula(event.currentTarget.value)}
          />
        </div>
        {presets.map((preset) => (
          <Button
            key={preset.formula}
            size="xs"
            variant={preset.formula === formula ? "secondary" : "ghost-muted"}
            aria-pressed={preset.formula === formula}
            onClick={() => setFormula(preset.formula)}
          >
            {preset.label}
          </Button>
        ))}
      </div>
      {used.length > 0 ? (
        <div className="grid grid-cols-[repeat(auto-fill,minmax(8.5rem,1fr))] gap-1.5">
          {used.map((index) => {
            const { amount, unit, raw } = numbers[index]!;
            const letter = numberLetter(index);
            return (
              <label key={index} className="flex min-w-0 items-center gap-1.5 text-xs">
                <span className="w-3 shrink-0 text-center font-mono font-semibold text-primary">
                  {letter}
                </span>
                <Input
                  size="compact"
                  font="mono"
                  inputMode="decimal"
                  autoComplete="off"
                  value={edits[index] ?? amount}
                  aria-label={gt`Value of ${{ letter }}, quoted as ${{ raw }}`}
                  aria-invalid={Number.isNaN(tried[index]) || undefined}
                  onChange={(event) => {
                    const value = event.currentTarget.value;
                    setEdits((current) => ({
                      ...current,
                      [index]: value === amount ? undefined : value,
                    }));
                  }}
                />
                {unit ? <span className="shrink-0 text-muted-foreground">{unit}</span> : null}
              </label>
            );
          })}
        </div>
      ) : null}
      <div className="flex min-h-6 flex-wrap items-center gap-x-4 gap-y-1 text-xs tabular-nums">
        <span className="text-muted-foreground">
          {gt`As quoted`}{" "}
          <span className={cn(!changed && "font-semibold text-foreground")}>{format(before)}</span>
        </span>
        <span aria-live="polite">
          {changed ? (
            <>
              <span className="text-muted-foreground">{gt`What if`}</span>{" "}
              <span className="font-semibold text-primary">{format(after)}</span>
              {Number.isFinite(difference) && Number.isFinite(before) && before !== 0 ? (
                <span className="text-muted-foreground">
                  {" "}
                  {signed.format(difference / Math.abs(before))}
                </span>
              ) : null}
            </>
          ) : null}
        </span>
        {changed ? (
          <Button size="xs" variant="ghost-muted" onClick={() => setEdits({})}>
            <RotateCcwIcon aria-hidden="true" />
            {gt`Reset`}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
