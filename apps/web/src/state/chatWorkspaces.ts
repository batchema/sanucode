import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  createChatWorkspaceAtoms,
  type EnvironmentChatWorkspace,
} from "@t3tools/client-runtime/state/chat-workspaces";
import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { environmentCatalog } from "../connection/catalog";
import { connectionAtomRuntime } from "../connection/runtime";
import { useRightPanelStore } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentProjects } from "./projects";
import { serverEnvironment } from "./server";
import { environmentShell } from "./shell";

export const chatWorkspaceEnvironment = createChatWorkspaceAtoms(connectionAtomRuntime, {
  catalogValueAtom: environmentCatalog.catalogValueAtom,
  serverConfigValueAtom: serverEnvironment.configValueAtom,
});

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

/** The panel store arranges a workspace's surfaces synchronously, so it keeps its own copy. */
export function startChatWorkspaceSync() {
  const synced = new Map<EnvironmentId, unknown>();
  return appAtomRegistry.subscribe(
    allPanelWorkspacesAtom,
    (environments) => {
      for (const [environmentId, workspaces] of environments) {
        if (workspaces === null || synced.get(environmentId) === workspaces) continue;
        synced.set(environmentId, workspaces);
        useRightPanelStore.getState().syncWorkspaces(environmentId, workspaces);
      }
    },
    { immediate: true },
  );
}
