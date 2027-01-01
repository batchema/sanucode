import { expect, it } from "vite-plus/test";
import { broadcastCases, gradeReview } from "./notebookStudyLogic";

it("offers the correct answer for every broadcasting exercise, including empty dimensions", () => {
  expect(broadcastCases.map(({ choices, correct }) => choices[correct])).toEqual([
    [3, 4],
    [2, 3, 4],
    null,
    [8, 7, 6, 5],
    null,
    [0, 3],
  ]);
});

it("advances a missed card only on due recall and restarts it on a lapse", () => {
  const day = 86_400_000;
  const missed = gradeReview([], "cell", false, 0);
  expect(gradeReview(missed, "cell", true, 1)).toEqual(missed);

  const due = missed[0]!.due;
  const learned = gradeReview(missed, "cell", true, due);
  expect(learned[0]?.due).toEqual(due + day);
  const next = gradeReview(learned, "cell", true, due + day);
  expect(next[0]?.due).toEqual(due + 4 * day);
  expect(gradeReview(next, "cell", false, due + 4 * day)).toEqual([
    { id: "cell", step: 0, due: due + 4 * day + 600_000 },
  ]);
});
