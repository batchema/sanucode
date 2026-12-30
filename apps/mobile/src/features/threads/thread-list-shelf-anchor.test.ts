import { describe, expect, it } from "vite-plus/test";
import {
  insertThreadListShelfSpacer,
  THREAD_LIST_SHELF_SPACER_KEY,
} from "./thread-list-shelf-spacer";

function types(items: ReadonlyArray<{ readonly type: string }>) {
  return insertThreadListShelfSpacer(items).map((item) =>
    "key" in item && item.key === THREAD_LIST_SHELF_SPACER_KEY ? "spacer" : item.type,
  );
}

describe("insertThreadListShelfSpacer", () => {
  it("keeps Inbox above the bottom-aligned Working, Snoozed and Settled shelves", () => {
    expect(
      types([
        { type: "list-inbox-header" },
        { type: "list-thread" },
        { type: "list-working-shelf" },
        { type: "list-thread" },
        { type: "list-snoozed-shelf" },
        { type: "list-settled-shelf" },
      ]),
    ).toEqual([
      "list-inbox-header",
      "list-thread",
      "spacer",
      "list-working-shelf",
      "list-thread",
      "list-snoozed-shelf",
      "list-settled-shelf",
    ]);
  });

  it("anchors Settled when there is no Snoozed shelf", () => {
    expect(types([{ type: "list-thread" }, { type: "list-settled-shelf" }])).toEqual([
      "list-thread",
      "spacer",
      "list-settled-shelf",
    ]);
  });

  it("anchors Working even when it is the only shelf", () => {
    expect(types([{ type: "list-working-shelf" }])).toEqual(["spacer", "list-working-shelf"]);
  });
});
