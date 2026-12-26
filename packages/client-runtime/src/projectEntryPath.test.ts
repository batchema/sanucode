import { describe, expect, it } from "vite-plus/test";

import { panelFileLinkPath, projectEntryPath, projectPanelPath } from "./projectEntryPath.ts";

describe("projectPanelPath", () => {
  it("keeps entries under a folder literally named ~ workspace-relative", () => {
    expect(projectPanelPath("~/notes.txt")).toBe("./~/notes.txt");
    expect(projectPanelPath("~\\notes.txt")).toBe("./~\\notes.txt");
    expect(projectPanelPath("src/notes.txt")).toBe("src/notes.txt");
    expect(projectEntryPath(projectPanelPath("~/notes.txt"))).toBe("~/notes.txt");
    expect(projectEntryPath("./src/notes.txt")).toBe("./src/notes.txt");
  });
});

it("opens chat links inside the panel workspace as project files and keeps external links read-only", () => {
  expect(panelFileLinkPath("/repo/report.md", undefined, "/repo")).toBe("report.md");
  expect(panelFileLinkPath("report.md", "/repo/docs", "/repo")).toBe("docs/report.md");
  expect(panelFileLinkPath("report.md", "/repo-other", "/repo")).toBe("/repo-other/report.md");
  expect(panelFileLinkPath("/repo/../report.md", "/repo", "/repo")).toBe("/repo/../report.md");
});
