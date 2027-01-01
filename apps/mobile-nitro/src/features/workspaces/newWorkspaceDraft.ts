import type { NewWorkspaceForm } from "@t3tools/client-runtime/state/chat-workspaces";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { openNewWorkspaceSheet } from "../../navigation/rootNavigation.ts";
import { appAtomRegistry } from "../../state/registry.ts";

export interface NewWorkspaceDraft extends Omit<NewWorkspaceForm, "startFromOrigin"> {
  /** Null takes the last used project. */
  readonly project: { readonly environmentId: EnvironmentId; readonly id: ProjectId } | null;
  /** Null follows the project's `newWorktreesStartFromOrigin`. */
  readonly startFromOrigin: boolean | null;
}

const BLANK: NewWorkspaceDraft = {
  project: null,
  name: "",
  folder: "project",
  baseBranch: "",
  newBranch: "",
  startFromOrigin: null,
  existingWorktree: null,
};

/** The New workspace form, which its branch page edits too. */
export const newWorkspaceDraftAtom = Atom.make(BLANK).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro:new-workspace-draft"),
);

export function updateNewWorkspace(patch: Partial<NewWorkspaceDraft>): void {
  appAtomRegistry.update(newWorkspaceDraftAtom, (draft) => ({ ...draft, ...patch }));
}

export function openNewWorkspace(): void {
  appAtomRegistry.set(newWorkspaceDraftAtom, BLANK);
  openNewWorkspaceSheet();
}
