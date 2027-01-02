import * as Schema from "effect/Schema";
import { describe, it, expect } from "@effect/vitest";
import {
  LayoutSchema,
  group,
  groups,
  initialLayout,
  place,
  prune,
  retain,
  reconcileLayout,
  removeTab,
  span,
  merge,
  allGroups,
} from "./workspaceLayout.js";

const decodeLayout = Schema.decodeSync(Schema.fromJsonString(LayoutSchema));

describe("workspace tab groups", () => {
  it("keeps two browsers in the chat group and moves only the dragged tab into the editor", () => {
    const start = {
      ...initialLayout,
      main: group("editor", ["file"]),
      right: group("chats", ["chat"]),
    };
    const a = place(start, "browser:a", "chats");
    const b = place(a, "browser:b", "chats");
    expect(b.right).toEqual({
      id: "chats",
      tabs: ["chat", "browser:a", "browser:b"],
      active: "browser:b",
    });
    const moved = place(b, "browser:b", "editor", undefined, "file");
    expect(moved.main).toEqual(group("editor", ["browser:b", "file"]));
    expect(moved.right).toEqual(a.right);
    expect(decodeLayout(JSON.stringify(moved))).toEqual(moved);
  });
  it("keeps chat history closed when a tool opens from outside the group", () => {
    const start = place(initialLayout, "chat", "right");
    const closed = removeTab(start, "chat");
    const editor = reconcileLayout(closed, ["file"], ["chat"], "main");
    expect(editor.main).toEqual(group("main", ["file"]));
    expect(editor.rightOpen).toBe(false);
    expect(reconcileLayout(editor, ["file"], ["chat"], "main")).toBe(editor);
  });
  it("docks an external terminal below and respects subsequent moves", () => {
    const terminal = "terminal:one";
    const opened = reconcileLayout(initialLayout, [terminal], [], "main");
    expect(opened.bottomOpen).toBe(true);
    expect(opened.bottom).toEqual(group("bottom", [terminal]));
    const moved = place(opened, terminal, "right");
    expect(reconcileLayout(moved, [terminal], [], "main")).toBe(moved);
  });
  it("collapses an empty source after a nested split, preserving the other groups", () => {
    const start = {
      ...initialLayout,
      main: group("editor", ["file", "diff", "browser"]),
      right: group("right", ["chat"]),
    };
    const columns = place(start, "browser", "editor", "right");
    const rows = place(columns, "diff", "editor", "bottom");
    expect(span(rows.main, false)).toBe(2);
    expect(span(rows.main, true)).toBe(2);
    const moved = place(rows, "diff", "right");
    expect(groups(moved.main)).toEqual(
      groups(columns.main).map((g) => (g.id === "editor" ? group("editor", ["file"]) : g)),
    );
    const merged = merge(moved, "main", "browser");
    expect(groups(merged.main)).toEqual([
      { id: "editor", tabs: ["file", "browser"], active: "browser" },
    ]);
    const closed = prune(retain(merged, new Set(["file", "browser"])));
    expect(closed.rightOpen).toBe(false);
    expect(allGroups(closed).flatMap((g) => g.tabs)).toEqual(["file", "browser"]);
  });
});
