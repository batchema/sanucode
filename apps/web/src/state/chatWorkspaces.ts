import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createChatWorkspaceAtoms,
  type EnvironmentChatWorkspace,
} from "@t3tools/client-runtime/state/chat-workspaces";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { ChatWorkspaceId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import {
  DraftId,
  discardEmptyWorkspaceDraft,
  type DraftThreadState,
  useComposerDraftStore,
} from "../composerDraftStore";
import { connectionAtomRuntime } from "../connection/runtime";
import { removeLocalStorageItem } from "../hooks/useLocalStorage";
import { useRightPanelStore, workspaceLayoutRef } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "./projects";
import { serverEnvironment } from "./server";
import { environmentShell } from "./shell";

export const chatWorkspaceEnvironment = createChatWorkspaceAtoms(connectionAtomRuntime, {
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

export const workLayoutKey = (ref: ScopedThreadRef) => "sanucode:work:v1:" + scopedThreadKey(ref);

export function retireWorkspace(environmentId: EnvironmentId, id: ChatWorkspaceId) {
  const layout = workspaceLayoutRef({ environmentId, id });
  useRightPanelStore.getState().removeThread(layout);
  removeLocalStorageItem(workLayoutKey(layout));
  for (const [key, draft] of Object.entries(
    useComposerDraftStore.getState().draftThreadsByThreadKey,
  )) {
    if (draft.environmentId === environmentId && draft.chatWorkspaceId === id)
      discardEmptyWorkspaceDraft(DraftId.make(key));
  }
}

export function toPanelWorkspace(
  { threadIds, worktreePath, ...workspace }: EnvironmentChatWorkspace,
  projectRoot: string,
) {
  return {
    ...workspace,
    cwd: worktreePath ?? projectRoot,
    chatKeys: threadIds.map((id) => scopedThreadKey(scopeThreadRef(workspace.environmentId, id))),
  };
}

/** Null while the machine's workspaces or projects are not known yet. */
const panelWorkspacesAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) => {
    const workspaces = get(chatWorkspaceEnvironment.environmentWorkspacesAtom(environmentId));
    if (workspaces === null || !get(environmentShell.hasSnapshotAtom(environmentId))) return null;
    const projects = get(environmentProjects.projectsAtom);
    return workspaces.flatMap((workspace) => {
      const project = projects.find(
        (entry) => entry.environmentId === environmentId && entry.id === workspace.projectId,
      );
      return project ? [toPanelWorkspace(workspace, project.workspaceRoot)] : [];
    });
  }).pipe(Atom.withLabel(`web-panel-workspaces:${environmentId}`)),
);

const allPanelWorkspacesAtom = Atom.make((get) =>
  [...enabledEnvironmentIds(get(environmentCatalog.catalogValueAtom))].map(
    (environmentId) => [environmentId, get(panelWorkspacesAtom(environmentId))] as const,
  ),
).pipe(Atom.withLabel("web-panel-workspaces"));

type DraftChats = ReadonlyMap<ChatWorkspaceId, ReadonlyArray<ScopedThreadRef>>;

/** The unsent drafts of each workspace. They join it on the server only when first sent. */
function draftChatsOf(draftThreads: Record<string, DraftThreadState>): DraftChats {
  const chats = new Map<ChatWorkspaceId, ScopedThreadRef[]>();
  for (const draft of Object.values(draftThreads)) {
    if (draft.chatWorkspaceId === undefined) continue;
    const refs = chats.get(draft.chatWorkspaceId) ?? [];
    refs.push(scopeThreadRef(draft.environmentId, draft.threadId));
    chats.set(draft.chatWorkspaceId, refs);
  }
  return chats;
}

const draftChatKeys = (chats: DraftChats, id: ChatWorkspaceId) =>
  (chats.get(id) ?? []).map(scopedThreadKey);

/** The drafts of `chats` that `other` does not have in the same workspace. */
function draftChatsNotIn(chats: DraftChats, other: DraftChats) {
  return [...chats].flatMap(([id, refs]) => {
    const kept = new Set(draftChatKeys(other, id));
    return refs.flatMap((ref) => (kept.has(scopedThreadKey(ref)) ? [] : [{ id, ref }]));
  });
}

type SyncedPanelWorkspace = ReturnType<typeof toPanelWorkspace>;

function withDraftChats(
  workspaces: ReadonlyArray<SyncedPanelWorkspace>,
  chats: DraftChats,
): SyncedPanelWorkspace[] {
  return workspaces.map((workspace) => {
    const added = draftChatKeys(chats, workspace.id).filter(
      (key) => !workspace.chatKeys.includes(key),
    );
    return added.length === 0
      ? workspace
      : { ...workspace, chatKeys: [...workspace.chatKeys, ...added] };
  });
}

/**
 * The panel store arranges a workspace's surfaces synchronously, so it keeps its own copy: the
 * server's list plus this browser's unsent drafts in each workspace.
 */
export function startChatWorkspaceSync() {
  const synced = new Map<EnvironmentId, unknown>();
  const listedIds = new Map<EnvironmentId, Set<ChatWorkspaceId>>();
  let drafts = draftChatsOf(useComposerDraftStore.getState().draftThreadsByThreadKey);
  const stopServerSync = appAtomRegistry.subscribe(
    allPanelWorkspacesAtom,
    (environments) => {
      for (const [environmentId, workspaces] of environments) {
        if (workspaces === null || synced.get(environmentId) === workspaces) continue;
        synced.set(environmentId, workspaces);
        // A missing project can hide a live workspace. Only the server list confirms a close.
        const listed = appAtomRegistry.get(
          chatWorkspaceEnvironment.environmentWorkspacesAtom(environmentId),
        );
        if (
          listed &&
          appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId))?.environment
            .capabilities.chatWorkspaces
        ) {
          const ids = new Set(listed.map((w) => w.id));
          for (const id of listedIds.get(environmentId) ?? []) {
            if (!ids.has(id)) retireWorkspace(environmentId, id);
          }
          listedIds.set(environmentId, ids);
        }
        useRightPanelStore
          .getState()
          .syncWorkspaces(environmentId, withDraftChats(workspaces, drafts));
      }
    },
    { immediate: true },
  );
  // A draft joins or leaves in place: a full sync from a list that lags a just-made workspace
  // would drop that workspace.
  const stopDraftSync = useComposerDraftStore.subscribe((state, previous) => {
    if (state.draftThreadsByThreadKey === previous.draftThreadsByThreadKey) return;
    const before = drafts;
    drafts = draftChatsOf(state.draftThreadsByThreadKey);
    for (const { id, ref } of draftChatsNotIn(before, drafts)) {
      // A sent draft's thread stays: its claim already put it in the server's list.
      const listed = appAtomRegistry
        .get(chatWorkspaceEnvironment.environmentWorkspacesAtom(ref.environmentId))
        ?.some((workspace) => workspace.id === id && workspace.threadIds.includes(ref.threadId));
      if (listed !== true) useRightPanelStore.getState().releaseWorkspaceChat(ref);
    }
    for (const { id, ref } of draftChatsNotIn(drafts, before)) {
      const panel = useRightPanelStore.getState();
      const checkout = Object.entries(panel.workspacesByCheckout).find(
        ([, workspace]) => workspace.id === id && workspace.environmentId === ref.environmentId,
      )?.[0];
      if (checkout !== undefined) panel.addWorkspaceChat(checkout, ref);
    }
  });
  return () => {
    stopServerSync();
    stopDraftSync();
  };
}
