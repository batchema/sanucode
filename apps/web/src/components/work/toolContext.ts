import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { PreviewAnnotationPayload } from "@t3tools/contracts/ipc";
import { createContext, use } from "react";

import type { ComposerImageAttachment } from "../../composerDraftStore";
import type { SideChatParentPanel } from "../../lib/sideChatPane";
import type { TerminalContextSelection } from "../../lib/terminalContext";
import { useThreadWorkspace } from "../../state/entities";

export const WorkspaceToolContext = createContext<{
  ref: ScopedThreadRef;
  projectId: ProjectId;
  worktreePath: string | null;
} | null>(null);
export function useToolWorkspace(ref: ScopedThreadRef | null) {
  const context = use(WorkspaceToolContext);
  const thread = useThreadWorkspace(ref);
  if (thread || !ref || !context) return thread;
  return ref.environmentId === context.ref.environmentId && ref.threadId === context.ref.threadId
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

export interface WorkspaceChatHost extends Pick<
  SideChatParentPanel,
  "runShellCommand" | "openToolDiff"
> {
  register: (key: string, value: WorkComposer | null) => void;
}
