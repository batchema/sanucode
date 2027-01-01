import {
  createChatWorkspaceAtoms,
  type EnvironmentChatWorkspace,
  workspaceChatKeys,
} from "@t3tools/client-runtime/state/chat-workspaces";
import type { ChatWorkspaceId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { connectionAtomRuntime } from "../connection/runtime.ts";
import type { NewChatWorkspace } from "./composerDrafts.ts";
import { environmentCatalog } from "./environmentCatalog.ts";
import { serverEnvironment } from "./server.ts";

export const chatWorkspaceEnvironment = createChatWorkspaceAtoms(connectionAtomRuntime, {
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export type WorkspaceRef = {
  readonly environmentId: EnvironmentId;
  readonly workspaceId: ChatWorkspaceId;
};

export const chatWorkspaceAtom = Atom.family(({ environmentId, workspaceId }: WorkspaceRef) =>
  Atom.make(
    (get): EnvironmentChatWorkspace | null =>
      get(chatWorkspaceEnvironment.environmentWorkspacesAtom(environmentId))?.find(
        (workspace) => workspace.id === workspaceId,
      ) ?? null,
  ),
);

/** Keys of the threads that are chats of a workspace, which the inbox leaves out. */
export const workspaceChatKeysAtom = Atom.map(
  chatWorkspaceEnvironment.workspacesAtom,
  workspaceChatKeys,
).pipe(
  Atom.withEquality<ReadonlySet<string>>(
    (a, b) => a.size === b.size && [...a].every((key) => b.has(key)),
  ),
  Atom.withLabel("nitro:workspace-chat-keys"),
);

type UnsentChat = {
  readonly environmentId: EnvironmentId;
  readonly workspace?: NewChatWorkspace | undefined;
};

/** Leaves out the unsent chats of open workspaces. Those of a closed one return to the inbox. */
export function withoutWorkspaceChats<T extends UnsentChat>(
  chats: ReadonlyArray<T>,
  workspaces: ReadonlyArray<EnvironmentChatWorkspace>,
): ReadonlyArray<T> {
  return chats.filter(
    ({ environmentId, workspace }) =>
      workspace === undefined ||
      !workspaces.some((open) => open.environmentId === environmentId && open.id === workspace.id),
  );
}
