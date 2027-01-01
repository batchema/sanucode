import { useAtomValue } from "@effect/atom-react";
import {
  workspaceActivity,
  workspaceChatKeys,
  workspaceChats,
} from "@t3tools/client-runtime/state/chat-workspaces";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { chatWorkspaceAtom, type WorkspaceRef } from "../../state/chatWorkspaces.ts";
import { launchingChatsAtom, withLaunchingThreads } from "../../state/threadOutbox.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { workspaceFolderAtom } from "../files/threadWorkspace.ts";

const NO_CHATS: ReadonlyArray<EnvironmentThreadShell> = [];

/** A workspace's chats, latest first, with those the outbox is starting. */
export const workspaceChatsAtom = Atom.family((ref: WorkspaceRef) =>
  Atom.make((get) => {
    const workspace = get(chatWorkspaceAtom(ref));
    if (workspace === null) return NO_CHATS;
    const launching = get(launchingChatsAtom).filter(
      (chat) => chat.environmentId === ref.environmentId && chat.workspace?.id === workspace.id,
    );
    const threadIds = [...workspace.threadIds, ...launching.map((chat) => chat.threadId)];
    return workspaceChats(
      withLaunchingThreads(get(environmentThreadShells.quietThreadShellsAtom), launching),
      workspaceChatKeys([{ ...workspace, threadIds }]),
    );
  }).pipe(
    Atom.withEquality<ReadonlyArray<EnvironmentThreadShell>>(
      (a, b) => a.length === b.length && a.every((chat, index) => chat === b[index]),
    ),
  ),
);

const workspaceActivityAtom = Atom.family((ref: WorkspaceRef) =>
  Atom.map(workspaceChatsAtom(ref), workspaceActivity).pipe(
    Atom.withEquality<ReturnType<typeof workspaceActivity>>(
      (a, b) => a.waiting === b.waiting && a.working === b.working,
    ),
  ),
);

const workspaceBranchAtom = Atom.family((ref: WorkspaceRef) =>
  Atom.make((get) => {
    const { cwd } = get(workspaceFolderAtom(ref));
    if (cwd === null) return null;
    const status = get(vcsEnvironment.status({ environmentId: ref.environmentId, input: { cwd } }));
    return AsyncResult.getOrElse(status, () => null)?.refName ?? null;
  }),
);

export const useWorkspaceActivity = (ref: WorkspaceRef) => useAtomValue(workspaceActivityAtom(ref));

/** "project · branch", or the project alone where the folder has no branch. */
export function useWorkspacePlace(ref: WorkspaceRef, projectTitle: string): string {
  const branch = useAtomValue(workspaceBranchAtom(ref));
  return branch === null ? projectTitle : `${projectTitle} · ${branch}`;
}
