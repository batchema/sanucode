import { describe, expect, it } from "vite-plus/test";

import {
  evaluateFormula,
  isClaimMissing,
  parseAmount,
  plainPhrase,
  quotedNumbers,
  sourceFlag,
} from "./EvidenceLedger.logic";

const valuesIn = (text: string) =>
  quotedNumbers(text).map(({ amount, scale }) => parseAmount(amount) * scale);

describe("numbers in quotes", () => {
  it.each([
    ["Of 1,234 patients, 45.5% improved", [1234, 0.455]],
    ["Revenue fell from $3.2 million to -$950,000", [3.2e6, -950_000]],
    ["Umsatz: 1.234,5 und 12,5 %", [1234.5, 0.125]],
    ["Between 10–20 cases of COVID-19 in H2O, v1.2.3", [10, 20]],
    ["Raised $5M after 7 m of rain", [5e6, 7]],
  ])("reads %s", (text, expected) => {
    const values = valuesIn(text);
    expect(values).toHaveLength(expected.length);
    for (const [index, value] of expected.entries()) expect(values[index]).toBeCloseTo(value);
  });
});

describe("what-if formulas", () => {
  it.each([
    ["(B - A) / A", 0.5],
    ["a + b * 2", 80],
    ["-A × 10%", -2],
    ["A − B − 1", -11],
  ])("evaluates %s", (formula, expected) => {
    expect(evaluateFormula(formula, [20, 30])).toBeCloseTo(expected);
  });
  it.each(["", "A +", "(A", "A B", "C", "A ** B", "alert(1)"])("rejects %j", (formula) => {
    expect(evaluateFormula(formula, [20, 30])).toBeNaN();
  });
});

describe("review flags", () => {
  it("finds a claim through reformatting but not rewording", () => {
    const draft = plainPhrase("## Results\n\n- **Survival** rose\n  by [12%](a.pdf) \\(p. 4\\).");
    expect(isClaimMissing("Survival rose by 12% (p. 4)", draft)).toBe(false);
    expect(isClaimMissing("Survival rose by 15%", draft)).toBe(true);
    expect(isClaimMissing("anything", null)).toBe(false);
  });

  it("flags only sources whose revisions are known to differ", () => {
    const source = { kind: "workspace", path: "a.pdf", revision: "1" } as const;
    expect(sourceFlag(source, new Map())).toBeNull();
    expect(sourceFlag(source, new Map([["workspace:a.pdf", "1"]]))).toBeNull();
    expect(sourceFlag(source, new Map([["workspace:a.pdf", "2"]]))).toBe("changed");
    expect(
      sourceFlag({ ...source, revision: null }, new Map([["workspace:a.pdf", "2"]])),
    ).toBeNull();
    expect(sourceFlag(source, new Map([["workspace:a.pdf", "missing"]]))).toBe("missing");
  });
});
