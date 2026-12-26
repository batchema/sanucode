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
  if (name.includes("\\") || segments.some((segment) => /^\.{0,2}$/.test(segment.trim()))) {
    return resolve(msg("Use a name without “\\”, empty folders, “.” or “..”."));
  }
  return null;
}

export function childEntryPath(folder: string, name: string): string {
  return folder === "" ? name : `${folder}/${name}`;
}

function renamedEntryPath(path: string, newName: string): string {
  const slash = path.lastIndexOf("/");
  return slash < 0 ? newName : `${path.slice(0, slash + 1)}${newName}`;
}

/** A name prompt's purpose: a new entry in `folder` ("" is the project folder), or a rename. */
export type ProjectEntryNameRequest =
  | { readonly _tag: "createFile" | "createFolder"; readonly folder: string }
  | { readonly _tag: "rename"; readonly relativePath: string };

/** The change a name typed into a prompt asks for, or why it cannot. Null when a rename keeps the name. */
export function projectEntryChangeForName(
  request: ProjectEntryNameRequest,
  name: string,
  resolve: M = mSource,
): { readonly change: ProjectEntryChange } | { readonly problem: string } | null {
  const trimmed = name.trim();
  const problem = projectEntryNameProblem(
    trimmed,
    { allowFolders: request._tag !== "rename" },
    resolve,
  );
  if (problem !== null) return { problem };
  if (request._tag !== "rename") {
    return {
      change: { _tag: request._tag, relativePath: childEntryPath(request.folder, trimmed) },
    };
  }
  const newRelativePath = renamedEntryPath(request.relativePath, trimmed);
  return newRelativePath === request.relativePath
    ? null
    : { change: { _tag: "rename", relativePath: request.relativePath, newRelativePath } };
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
