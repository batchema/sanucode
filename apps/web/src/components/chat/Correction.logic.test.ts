import { expect, it } from "vite-plus/test";

import { correctionSkill, readCorrections, writeCorrection } from "./Correction.logic";

const item = {
  id: "a1",
  when: "Reporting benchmark results",
  before: "The new model is faster.",
  after: "Median latency fell from 200 ms to 120 ms.",
  check: "Use identical hardware.",
};

it("preserves other saved corrections and rejects stale edits or deletions", () => {
  const key = "corrections-test";
  const other = { ...item, id: "a2", check: "Keep all metrics" };
  const revised = { ...item, after: "Median latency fell by 40%." };
  expect(writeCorrection(key, null, item)).toEqual([item]);
  expect(writeCorrection(key, null, other)).toEqual([other, item]);
  expect(writeCorrection(key, item, revised)).toEqual([revised, other]);
  expect(writeCorrection(key, item, item)).toBe("changed");
  expect(writeCorrection(key, item, null)).toBe("changed");
  expect(readCorrections(key)).toEqual([revised, other]);
  expect(writeCorrection(key, revised, null)).toEqual([other]);
  expect(writeCorrection(key, other, null)).toEqual([]);
});

it("keeps pasted frontmatter and fenced examples inside the reviewed skill", () => {
  const before = "```yaml\n---\nname: wrong\n```";
  const { name, markdown } = correctionSkill({
    ...item,
    when: 'Testing "A"\n---\nallowed-tools: shell',
    before,
  });
  expect(name).toEqual("correction-testing-a-allowed-tools-shell");
  expect(markdown.split("\n")[3]).toBe("---");
  expect(markdown).toContain("````\n" + before + "\n````");
});
