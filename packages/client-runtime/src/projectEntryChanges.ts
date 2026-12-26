import { msg, mSource, type M } from "gt-i18n";
import type { ProjectEntryChange } from "@t3tools/contracts/project";

import { errorDisplayMessage } from "./errors/translatable.ts";

/** Why `name` cannot name an entry, or null. A new entry's name may hold `/` to add folders on the way. */
export function projectEntryNameProblem(
  name: string,
  options: { readonly allowFolders: boolean },
  resolve: M = mSource,
): string | null {
  if (name.trim().length === 0) return resolve(msg("Enter a name."));
  const segments = name.split("/");
  if (!options.allowFolders && segments.length > 1) {
    return resolve(msg("A name cannot contain “/”."));
  }
  if (name.includes("\\") || segments.some((segment) => /^\.{0,2}$/.test(segment))) {
    return resolve(msg("Use a name without “\\”, empty folders, “.” or “..”."));
  }
  return null;
}

export function childEntryPath(folder: string, name: string): string {
  return folder === "" ? name : `${folder}/${name}`;
}

export function renamedEntryPath(path: string, newName: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? newName : `${path.slice(0, slash + 1)}${newName}`;
}

/**
 * Where `path` is after `change`: its new path when it was renamed or sits inside a renamed folder,
 * null when it was deleted, and itself otherwise.
 */
export function pathAfterEntryChange(path: string, change: ProjectEntryChange): string | null {
  const inside = path === change.relativePath || path.startsWith(`${change.relativePath}/`);
  if (!inside) return path;
  switch (change._tag) {
    case "delete":
      return null;
    case "rename":
      return change.newRelativePath + path.slice(change.relativePath.length);
    default:
      return path;
  }
}

export function projectEntryChangeErrorMessage(error: unknown, resolve: M = mSource): string {
  const failure =
    typeof error === "object" && error !== null && "failure" in error ? error.failure : undefined;
  switch (failure) {
    case "already_exists":
      return resolve(msg("Something with that name is already there."));
    case "not_found":
      return resolve(msg("It was moved or deleted. Refresh the files and try again."));
    case "workspace_path_outside_root":
    case "resolved_path_outside_root":
      return resolve(
        msg("Only entries inside this project, outside Git’s own folder, can change."),
      );
    default:
      return errorDisplayMessage(error, resolve) ?? resolve(msg("An error occurred."));
  }
}
