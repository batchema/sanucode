import { msg } from "gt-i18n";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";

import { useMessages } from "../../i18n/messages.ts";
import type { FolderRef } from "../../routes.ts";
import { chatWorkspaceAtom } from "../../state/chatWorkspaces.ts";
import { newChatDraftAtom } from "../../state/newChat.ts";
import { useOptionalAtomValue } from "../../state/optionalAtom.ts";
import {
  environmentThreadDetails,
  environmentThreadShells,
  projectAtomOrNone,
} from "../../state/threads.ts";

/** Where the files of a workspace are: its project, and its folder once both are known. */
export const workspaceFolderAtom = Atom.family(
  (ref: Extract<FolderRef, { readonly threadId?: undefined }>) =>
    Atom.make((get) => {
      const workspace = get(chatWorkspaceAtom(ref));
      const project = get(projectAtomOrNone(ref.environmentId, workspace?.projectId));
      return {
        workspace,
        project,
        cwd: workspace?.worktreePath ?? project?.workspaceRoot ?? null,
      };
    }),
);

/**
 * The folder a thread works in, its worktree or its project's, and the project's name. A
 * new-thread draft has no thread yet, so its workspace's or project's folder stands in, as
 * apps/mobile's NewTaskFiles browses it. A workspace's folder needs no thread at all.
 */
export function useThreadWorkspace(ref: FolderRef) {
  const threadRef = ref.threadId === undefined ? null : ref;
  const thread = useOptionalAtomValue(
    threadRef && environmentThreadDetails.threadOutlineAtom(threadRef),
  );
  const shell = useOptionalAtomValue(
    threadRef && environmentThreadShells.quietThreadShellAtom(threadRef),
  );
  const worktreePath = useOptionalAtomValue(
    threadRef && environmentThreadDetails.worktreePathAtom(threadRef),
  );
  const workspace = useOptionalAtomValue(
    ref.threadId === undefined ? workspaceFolderAtom(ref) : null,
  );
  const draft = useAtomValue(newChatDraftAtom, (current) =>
    current?.threadId === ref.threadId ? current : null,
  );
  const projectId =
    shell?.projectId ?? thread?.projection.thread.projectId ?? draft?.projectId ?? null;
  const threadProject = useAtomValue(projectAtomOrNone(ref.environmentId, projectId));
  const project = workspace?.project ?? threadProject;
  const m = useMessages();
  return {
    thread,
    cwd:
      workspace?.cwd ??
      worktreePath ??
      draft?.workspace?.worktreePath ??
      project?.workspaceRoot ??
      null,
    projectName: project?.title ?? m(msg("Files")),
  };
}
