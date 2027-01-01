import { createContext, use } from "react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import type { ComposerImageAttachment } from "../../composerDraftStore";
import type { TerminalContextSelection } from "../../lib/terminalContext";

export const WorkspaceToolContext = createContext<{
  ref: ScopedThreadRef;
  projectId: ProjectId;
  worktreePath: string | null;
} | null>(null);
export function useWorkspaceToolLocation(ref: ScopedThreadRef | null) {
  const context = use(WorkspaceToolContext);
  return ref &&
    context &&
    ref.environmentId === context.ref.environmentId &&
    ref.threadId === context.ref.threadId
    ? context
    : null;
}

export interface WorkComposer {
  sendAnnotation: (
    annotation: PreviewAnnotationPayload,
    image: ComposerImageAttachment | null,
  ) => void;
  addTerminalContext: (selection: TerminalContextSelection) => void;
}
