import {
  projectEntryChangeErrorMessage,
  projectEntryChangeForName,
  type ProjectEntryNameRequest,
} from "@t3tools/client-runtime/project-entry-changes";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectEntryChange } from "@t3tools/contracts/project";
import { msg } from "gt-i18n";

import { m } from "../../i18n/messages.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { alert, confirm, prompt } from "../../ui/uikit.ts";

/** The project folder whose entries change; `projectName` names it in prompts. */
export interface ProjectEntryTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly projectName: string;
}

type ChangeOutcome =
  | { readonly _tag: "done" }
  | { readonly _tag: "interrupted" }
  | { readonly _tag: "failed"; readonly message: string };

async function changeEntry(
  target: ProjectEntryTarget,
  change: ProjectEntryChange,
): Promise<ChangeOutcome> {
  const result = await runAtomCommand(
    appAtomRegistry,
    projectEnvironment.changeEntry,
    { environmentId: target.environmentId, input: { cwd: target.cwd, change } },
    { reportFailure: false },
  );
  if (result._tag === "Success") return { _tag: "done" };
  if (isAtomCommandInterrupted(result)) return { _tag: "interrupted" };
  return {
    _tag: "failed",
    message: projectEntryChangeErrorMessage(squashAtomCommandFailure(result), m),
  };
}

/**
 * Asks for a name until the change is made or the prompt is cancelled. A problem with the name, or
 * the server's refusal, asks again with the typed name kept. Resolves the change it made, or null.
 */
async function promptForName(
  target: ProjectEntryTarget,
  request: ProjectEntryNameRequest,
  initialValue: string,
): Promise<ProjectEntryChange | null> {
  const rename = request._tag === "rename";
  const folder = request._tag === "createFolder";
  let value = initialValue;
  let message = rename
    ? ""
    : m(
        msg`In ${{ location: request.folder || target.projectName }}. Use “/” to add folders on the way.`,
      );
  for (;;) {
    const entered = await prompt({
      title: rename
        ? m(msg({ context: "title, renames a file or folder" })`Rename`)
        : folder
          ? m(msg("New folder"))
          : m(msg("New file")),
      message,
      placeholder: rename ? "" : folder ? m(msg("drafts")) : m(msg("notes.md")),
      initialValue: value,
      confirmText: rename
        ? m(msg({ context: "verb, confirms renaming a file or folder" })`Rename`)
        : m(msg({ context: "verb, creates a file or folder" })`Create`),
    });
    if (entered === undefined) return null;
    const next = projectEntryChangeForName(request, entered, m);
    if (next === null) return null;
    value = entered;
    if ("problem" in next) {
      message = next.problem;
      continue;
    }
    const outcome = await changeEntry(target, next.change);
    if (outcome._tag === "done") return next.change;
    if (outcome._tag === "interrupted") return null;
    message = outcome.message;
  }
}

export function createProjectEntry(
  target: ProjectEntryTarget,
  kind: "createFile" | "createFolder",
  folder: string,
): Promise<ProjectEntryChange | null> {
  return promptForName(target, { _tag: kind, folder }, "");
}

export function renameProjectEntry(
  target: ProjectEntryTarget,
  relativePath: string,
): Promise<ProjectEntryChange | null> {
  return promptForName(
    target,
    { _tag: "rename", relativePath },
    relativePath.slice(relativePath.lastIndexOf("/") + 1),
  );
}

export async function deleteProjectEntry(
  target: ProjectEntryTarget,
  relativePath: string,
  isFolder: boolean,
): Promise<ProjectEntryChange | null> {
  const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
  const confirmed = await confirm({
    title: isFolder
      ? m(msg`Delete the folder “${{ name }}” and everything in it?`)
      : m(msg`Delete “${{ name }}”?`),
    message: m(msg("This cannot be undone.")),
    confirmText: m(msg({ context: "verb, confirms deleting a file or folder" })`Delete`),
    destructive: true,
  });
  if (!confirmed) return null;
  const change: ProjectEntryChange = { _tag: "delete", relativePath };
  const outcome = await changeEntry(target, change);
  if (outcome._tag === "failed") alert(m(msg("Could not delete")), outcome.message);
  return outcome._tag === "done" ? change : null;
}
