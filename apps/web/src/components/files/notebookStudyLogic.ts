import * as Schema from "effect/Schema";

const day = 24 * 60 * 60_000;
const intervals = [10 * 60_000, day, 3 * day, 7 * day, 14 * day, 30 * day];

export const Reviews = Schema.Array(
  Schema.Struct({
    id: Schema.String,
    due: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 8.64e15 })),
    step: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: intervals.length - 1 })),
  }),
);
type Reviews = typeof Reviews.Type;

export function gradeReview(reviews: Reviews, id: string, correct: boolean, now: number): Reviews {
  const card = reviews.find((entry) => entry.id === id);
  // Practicing early is welcome, but doesn't count as spaced recall.
  if (correct && (!card || card.due > now)) return reviews;
  const step = correct && card ? card.step + 1 : 0;
  const delay = intervals[step];
  const next = reviews.filter((entry) => entry.id !== id);
  if (delay !== undefined) next.push({ id, step, due: now + delay });
  return next.toSorted((a, b) => a.due - b.due);
}

type Shape = readonly number[];

function broadcastAxes(left: Shape, right: Shape) {
  const rank = Math.max(left.length, right.length);
  return Array.from({ length: rank }, (_, index) => {
    const axis = index - rank;
    const a = left.at(axis);
    const b = right.at(axis);
    const x = a ?? 1;
    const y = b ?? 1;
    const result = x === 1 ? y : y === 1 || x === y ? x : null;
    return { axis, a, b, result };
  });
}

function broadcastCase(left: Shape, right: Shape, first: Shape, second: Shape) {
  const axes = broadcastAxes(left, right);
  const conflict = axes.findLast((axis) => axis.result === null);
  const choices = [first, second, null];
  const correct = choices.findIndex((shape) =>
    shape
      ? !conflict &&
        shape.length === axes.length &&
        axes.every((axis, i) => axis.result === shape[i])
      : !!conflict,
  );
  return { id: `tensor:${left}+${right}`, axes, choices, conflict, correct };
}

export const broadcastCases = [
  broadcastCase([3, 1], [1, 4], [3, 4], [4, 3]),
  broadcastCase([2, 3, 4], [4], [2, 3], [2, 3, 4]),
  broadcastCase([2, 3], [2], [2, 3], [2, 2]),
  broadcastCase([8, 1, 6, 1], [7, 1, 5], [8, 7, 6, 5], [8, 1, 6, 5]),
  broadcastCase([5, 2, 4], [3, 1], [5, 3, 4], [5, 2, 4]),
  broadcastCase([0, 3], [1, 3], [1, 3], [0, 3]),
];
