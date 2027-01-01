import {
  normalizeProjectPathForComparison,
  resolveWorkspaceFilePath,
  workspaceRelativeFilePath,
} from "@t3tools/shared/path";

// The server reads a leading `~/` (or `~\`) as the home directory, so a workspace entry inside a
// folder literally named `~` is opened as `./~/...` and listed as `~/...`.
export function projectPanelPath(path: string): string {
  return path.startsWith("~/") || path.startsWith("~\\") ? `./${path}` : path;
}

export function projectEntryPath(path: string): string {
  return path.startsWith("./~/") || path.startsWith("./~\\") ? path.slice(2) : path;
}

// A side chat or pull request can resolve a link against a different folder than the
// panel. Only paths inside the panel's own workspace can use its editable file surface.
export function panelFileLinkPath(
  path: string,
  sourceRoot: string | undefined,
  panelRoot: string | undefined,
): string {
  if (!panelRoot) return path;
  const target =
    sourceRoot &&
    normalizeProjectPathForComparison(sourceRoot) !== normalizeProjectPathForComparison(panelRoot)
      ? resolveWorkspaceFilePath(path, sourceRoot)
      : path;
  const relative = workspaceRelativeFilePath(target, panelRoot);
  return relative === null ? target : projectPanelPath(relative);
}
