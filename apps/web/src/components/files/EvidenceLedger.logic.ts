import * as Schema from "effect/Schema";

export const MAX_QUOTE_LENGTH = 4_000;
export const MAX_CLAIM_LENGTH = 500;
export const MAX_QUOTES = 200;

const EvidenceSource = Schema.Struct({
  kind: Schema.Literals(["workspace", "device"]),
  /** Workspace-relative path, or the name of a file picked from this device. */
  path: Schema.String,
  /** The file's revision when the quote was saved or last checked; null when not reported. */
  revision: Schema.NullOr(Schema.String),
});
export type EvidenceSource = typeof EvidenceSource.Type;

const EvidenceQuote = Schema.Struct({
  id: Schema.String,
  source: EvidenceSource,
  pages: Schema.Array(Schema.String),
  text: Schema.String,
  /** Phrases copied from the draft. */
  claims: Schema.Array(Schema.String),
});
export type EvidenceQuote = typeof EvidenceQuote.Type;

export const EvidenceQuotes = Schema.Array(EvidenceQuote);
export type EvidenceQuotes = typeof EvidenceQuotes.Type;

export interface EvidencePassage {
  readonly text: string;
  readonly pages: readonly string[];
}

export const evidenceStorageKey = (environmentId: string, cwd: string, draftPath: string) =>
  "sanucode.evidence." + JSON.stringify([environmentId, cwd, draftPath]);

export const sourceKey = ({ kind, path }: Pick<EvidenceSource, "kind" | "path">) =>
  `${kind}:${path}`;

export const isSameQuote = (left: EvidenceQuote, right: Omit<EvidenceQuote, "id">) =>
  sourceKey(left.source) === sourceKey(right.source) &&
  left.text === right.text &&
  left.pages.join("\0") === right.pages.join("\0");

/** Current revision per source key. A missing key means the source can't be checked now. */
export type SourceRevisions = ReadonlyMap<string, string | "missing">;

export function sourceFlag(source: EvidenceSource, revisions: SourceRevisions) {
  const current = revisions.get(sourceKey(source));
  if (current === undefined) return null;
  if (current === "missing") return "missing" as const;
  return source.revision !== null && source.revision !== current ? ("changed" as const) : null;
}

/** Reduces Markdown to its words, so reformatting a phrase doesn't count as changing it. */
export function plainPhrase(markdown: string) {
  return markdown
    .replaceAll("&#32;", " ")
    .replace(/\[([^[\]\n]*)\]\([^()\n]*\)/g, "$1")
    .replace(/^[ \t]*(?:>[ \t]*|(?:#{1,6}|[-+*]|\d{1,9}[.)])[ \t]+)+/gm, "")
    .replace(/[*_~`\\]/g, "")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

/** `plainDraft` is null while the whole draft isn't available, which flags nothing. */
export const isClaimMissing = (claim: string, plainDraft: string | null) =>
  plainDraft !== null && !plainDraft.includes(plainPhrase(claim));

export interface QuotedNumber {
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  /** The digits without the unit, as an editable starting value. */
  readonly amount: string;
  readonly unit: string;
  readonly scale: number;
}

const DIGITS = String.raw`(?:\d{1,3}(?:[,\u00a0\u202f]\d{3})+(?:\.\d+)?|\d{1,3}(?:\.\d{3})+,\d+|\d+,\d{1,2}|\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?(?![\p{N}]|[.,]\p{N})`;
// Skips digits inside names such as "H2O", "COVID-19" and "v1.2.3".
const QUOTED_NUMBER = new RegExp(
  String.raw`(?<![\p{L}\p{N}_.,]|\p{L}[-‐‑])(?:(?<![^\s(])([-−]))?[$€£¥]?(${DIGITS})(\s?%|\s?(?:percent|per cent|thousand|million|billion|trillion|mn|bn|tn)\b|(?<=[$€£¥][\d.,]+)\s?[kmb]\b)?`,
  "giu",
);
const AMOUNT = new RegExp(`^([-−])?(${DIGITS})$`, "iu");

const SCALES: Readonly<Record<string, number>> = {
  "%": 0.01,
  percent: 0.01,
  "per cent": 0.01,
  thousand: 1e3,
  k: 1e3,
  million: 1e6,
  mn: 1e6,
  m: 1e6,
  billion: 1e9,
  bn: 1e9,
  b: 1e9,
  trillion: 1e12,
  tn: 1e12,
};

export function quotedNumbers(text: string): QuotedNumber[] {
  return Array.from(text.matchAll(QUOTED_NUMBER), (match) => {
    const unit = (match[3] ?? "").replace(/\s+/g, " ").trim();
    return {
      start: match.index,
      end: match.index + match[0].length,
      raw: match[0].replace(/\s+/g, " "),
      amount: (match[1] ?? "") + match[2]!,
      unit,
      scale: SCALES[unit.toLowerCase()] ?? 1,
    };
  });
}

/** Reads a number the way `quotedNumbers` does; NaN when it isn't one. */
export function parseAmount(text: string) {
  const match = AMOUNT.exec(text.trim());
  if (!match) return Number.NaN;
  const digits = match[2]!.replace(/[\u00a0\u202f]/g, "");
  const decimalComma = /^\d+,\d{1,2}(?!\d)/.test(digits) || /^\d{1,3}(?:\.\d{3})+,/.test(digits);
  const value = Number(
    decimalComma ? digits.replaceAll(".", "").replace(",", ".") : digits.replaceAll(",", ""),
  );
  return match[1] ? -value : value;
}

export const numberLetter = (index: number) => String.fromCharCode(65 + index);

/** Indexes of the numbers a formula names, in order. */
export const formulaNumbers = (formula: string) =>
  [
    ...new Set(
      Array.from(formula.toUpperCase().matchAll(/[A-Z]/g), ([letter]) => letter.charCodeAt(0) - 65),
    ),
  ].toSorted((left, right) => left - right);

/** Evaluates + − × ÷, brackets and % over lettered numbers. NaN when the formula is malformed. */
export function evaluateFormula(formula: string, values: readonly number[]): number {
  const tokens = formula.toUpperCase().match(/\d+(?:\.\d+)?|\.\d+|\S/g) ?? [];
  let at = 0;
  const take = (...accepted: string[]) => {
    const token = tokens[at];
    if (token === undefined || !accepted.includes(token)) return false;
    at += 1;
    return true;
  };
  const operand = (): number => {
    if (take("-", "−")) return -operand();
    let value = Number.NaN;
    if (take("(")) {
      const inner = sum();
      if (take(")")) value = inner;
    } else {
      const token = tokens[at] ?? "";
      at += 1;
      if (/^[A-Z]$/.test(token)) value = values[token.charCodeAt(0) - 65] ?? Number.NaN;
      else if (/^[\d.]+$/.test(token)) value = Number(token);
    }
    while (take("%")) value /= 100;
    return value;
  };
  const product = (): number => {
    let value = operand();
    for (;;) {
      if (take("*", "×")) value *= operand();
      else if (take("/", "÷")) value /= operand();
      else return value;
    }
  };
  const sum = (): number => {
    let value = product();
    for (;;) {
      if (take("+")) value += product();
      else if (take("-", "−")) value -= product();
      else return value;
    }
  };
  const result = sum();
  return at === tokens.length ? result : Number.NaN;
}
