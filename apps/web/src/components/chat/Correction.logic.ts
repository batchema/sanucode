import * as Schema from "effect/Schema";

import { getLocalStorageItem, setLocalStorageItem } from "~/hooks/useLocalStorage";

const CorrectionEntry = Schema.Struct({
  id: Schema.String,
  when: Schema.String,
  before: Schema.String,
  after: Schema.String,
  check: Schema.String,
});
const Corrections = Schema.Array(CorrectionEntry);
const sameCorrection = Schema.toEquivalence(CorrectionEntry);

export type Correction = (typeof Corrections.Type)[number];

export function readCorrections(key: string) {
  try {
    return getLocalStorageItem(key, Corrections) ?? [];
  } catch {
    return null;
  }
}

export function writeCorrection(key: string, original: Correction | null, next: Correction | null) {
  const items = readCorrections(key);
  if (!items) return "unavailable";
  if (original && !items.some((item) => sameCorrection(item, original))) {
    return "changed";
  }
  const updated = items.filter((item) => item.id !== original?.id);
  if (next) updated.unshift(next);
  try {
    setLocalStorageItem(key, updated, Corrections);
    return updated;
  } catch {
    return "unavailable";
  }
}

function example(text: string) {
  let length = 3;
  for (const run of text.matchAll(/`+/g)) length = Math.max(length, run[0].length + 1);
  const fence = "`".repeat(length);
  return `${fence}\n${text}\n${fence}`;
}

export function correctionPrompt(item: Correction) {
  return [
    `Apply this correction in the following situation.\n${item.when}`,
    "Avoid this example",
    example(item.before),
    "Use this instead",
    example(item.after),
    `Acceptance check\n${item.check}`,
  ].join("\n\n");
}

export function correctionSkill(item: Correction) {
  const slug = item.when
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{M}/gu, "")
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 52)
    .replace(/^-|-$/g, "");
  const name = `correction-${slug || item.id.replace(/[^a-z0-9]/g, "").slice(0, 8) || "example"}`;
  const description = JSON.stringify(item.when);
  const markdown = `---\nname: ${name}\ndescription: ${description}\n---\n\n${correctionPrompt(item)}\n`;
  return { name, markdown };
}
