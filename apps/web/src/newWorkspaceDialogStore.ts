import type { ScopedProjectRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

type WorkspaceDialogRequest =
  /** `projectRef` is `null` for the dialog to pick a project. */
  | { readonly kind: "new"; readonly projectRef: ScopedProjectRef | null }
  | { readonly kind: "rename"; readonly checkout: string };

export const useNewWorkspaceRequest = create<{ request: WorkspaceDialogRequest | null }>(() => ({
  request: null,
}));

export function requestNewWorkspace(projectRef: ScopedProjectRef | null) {
  useNewWorkspaceRequest.setState({ request: { kind: "new", projectRef } });
}

export function requestRenameWorkspace(checkout: string) {
  useNewWorkspaceRequest.setState({ request: { kind: "rename", checkout } });
}

export function finishNewWorkspace() {
  useNewWorkspaceRequest.setState({ request: null });
}
