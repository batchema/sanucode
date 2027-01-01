import { useAtomValue } from "@effect/atom-react";
import {
  newWorkspaceInput,
  suggestedWorkspaceName,
  workspaceOfFolder,
  worktreeLabel,
} from "@t3tools/client-runtime/state/chat-workspaces";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import { openWorkspacePage } from "../../navigation/rootNavigation.ts";
import type { DetailRoutes } from "../../routes.ts";
import { chatWorkspaceEnvironment } from "../../state/chatWorkspaces.ts";
import { commandError, formatQueryError } from "../../state/forge.ts";
import { projectSettingsOf } from "../../state/newChat.ts";
import { readPreferences } from "../../state/preferences.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { workspaceConnections } from "../../state/threadList.ts";
import { environmentProjects } from "../../state/threads.ts";
import { vcsEnvironment } from "../../state/vcs.ts";
import { Button } from "../../ui/Button.tsx";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { dismissKeyboard } from "../../ui/uikit.ts";
import { BranchListPage } from "../newChat/NewChatBranchScreen.tsx";
import { FieldRow, Note, SettingsPage, ValueRow } from "../settings/controls.tsx";
import { newWorkspaceDraftAtom, updateNewWorkspace } from "./newWorkspaceDraft.ts";

const NO_STATUS = Atom.make(null);
const NO_FLAG = Atom.make(false);
const NO_WORKTREES = Atom.make(null);
const keyOf = (project: { readonly environmentId: string; readonly id: string }) =>
  `${project.environmentId}:${project.id}`;

/** The form resolved against its project: what its fields show, and the request it makes. */
function useNewWorkspace() {
  const m = useMessages();
  const draft = useAtomValue(newWorkspaceDraftAtom);
  const manageable = useAtomValue(chatWorkspaceEnvironment.manageableEnvironmentIdsAtom);
  const workspaces = useAtomValue(chatWorkspaceEnvironment.workspacesAtom);
  const projects = useAtomValue(environmentProjects.projectsAtom).filter(
    (project) =>
      manageable.has(project.environmentId) && project.archivedAt == null && !project.isScratch,
  );
  const [lastProject] = useState(() => readPreferences().lastThreadProject);
  const wanted =
    draft.project !== null
      ? keyOf(draft.project)
      : lastProject === null
        ? null
        : `${lastProject.environmentId}:${lastProject.projectId}`;
  const project = projects.find((entry) => keyOf(entry) === wanted) ?? projects[0] ?? null;
  const config = useAtomValue(serverEnvironment.configValueAtom(project?.environmentId ?? null));
  const status = useAtomValue(
    project === null
      ? NO_STATUS
      : vcsEnvironment.status({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        }),
    (result) => (result === null ? null : AsyncResult.getOrElse(result, () => null)),
  );
  const canWorktree = status?.isRepo !== false;
  // Older machines cannot open a workspace over a worktree that already exists.
  const canReopen = useAtomValue(
    project === null ? NO_FLAG : chatWorkspaceEnvironment.lifecycleAtom(project.environmentId),
  );
  const folder =
    (draft.folder === "worktree" && !canWorktree) ||
    (draft.folder === "existing_worktree" && !canReopen)
      ? ("project" as const)
      : draft.folder;
  const worktrees = useAtomValue(
    project === null || folder !== "existing_worktree"
      ? NO_WORKTREES
      : chatWorkspaceEnvironment.worktrees({
          environmentId: project.environmentId,
          input: { projectId: project.id },
        }),
    (result) => ({
      list: result === null ? null : (AsyncResult.getOrElse(result, () => null)?.worktrees ?? null),
      error: result?._tag === "Failure" ? formatQueryError(result.cause, m) : null,
    }),
  );
  const choice =
    worktrees.list?.find(
      ({ worktreePath }) => worktreePath === draft.existingWorktree?.worktreePath,
    ) ?? null;
  const form = {
    ...draft,
    folder,
    baseBranch: draft.baseBranch || (status?.refName ?? ""),
    startFromOrigin:
      draft.startFromOrigin ?? projectSettingsOf(config, project).newWorktreesStartFromOrigin,
    existingWorktree: choice,
  };
  const folderWorkspace = (worktreePath: string | null) =>
    project &&
    workspaceOfFolder(workspaces, {
      environmentId: project.environmentId,
      projectId: project.id,
      worktreePath,
    });
  // The machine matches a worktree's workspace through symlinks too.
  const existing =
    folder === "project"
      ? folderWorkspace(null)
      : folder === "existing_worktree" && choice !== null
        ? (workspaces.find(
            ({ environmentId, id }) =>
              environmentId === project?.environmentId && id === choice.workspaceId,
          ) ?? folderWorkspace(choice.worktreePath))
        : null;
  return {
    projects,
    project,
    branch: status?.refName ?? null,
    canWorktree,
    canReopen,
    worktrees,
    form,
    existing,
  };
}

export function NewWorkspaceScreen() {
  const m = useMessages();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { projects, project, branch, canWorktree, canReopen, worktrees, form, existing } =
    useNewWorkspace();
  const environments = useAtomValue(workspaceConnections.environmentsAtom);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (project === null) {
    return (
      <SettingsPage>
        <Note>{m(msg("Add a project first."))}</Note>
      </SettingsPage>
    );
  }

  const { environmentId } = project;
  const input = newWorkspaceInput(form, project);
  const submit = async () => {
    dismissKeyboard();
    setError(null);
    if (existing !== null) {
      openWorkspacePage({ environmentId, workspaceId: existing.id });
      return;
    }
    if (input === null) return;
    setCreating(true);
    const result = await runAtomCommand(
      appAtomRegistry,
      chatWorkspaceEnvironment.create,
      { environmentId, input },
      { reportFailure: false },
    );
    setCreating(false);
    if (result._tag !== "Success") {
      setError(commandError(result, m));
      return;
    }
    // Someone who left the sheet meanwhile stays where they went; the list has the workspace.
    if (navigation.isFocused()) {
      openWorkspacePage({ environmentId, workspaceId: result.value.workspace.id });
    }
  };

  const machines = new Set(projects.map((entry) => entry.environmentId));
  const projectLabel = (entry: typeof project) => {
    const machine = environments.find(
      (environment) => environment.environmentId === entry.environmentId,
    );
    return machines.size > 1 && machine !== undefined
      ? `${entry.title} · ${machine.environmentLabel}`
      : entry.title;
  };
  const folderChoices = (["project", "existing_worktree", "worktree"] as const).filter(
    (folder) =>
      folder === "project" ||
      (folder === "worktree" && canWorktree) ||
      (folder === "existing_worktree" && canReopen),
  );
  const folderLabels = {
    project: m(msg("Project folder")),
    existing_worktree: m(msg("Existing worktree")),
    worktree: m(msg("New worktree")),
  };
  const showsName = existing === null;
  const showsProject = projects.length > 1;
  return (
    <View layout={{ flex: 1 }}>
      <NavigationBar itemStyle="standard" title={{ text: m(msg("New workspace")) }} />
      <SettingsPage lazy>
        <Note key="about">{m(msg("A place to work on documents with agents beside you."))}</Note>
        {showsName || showsProject ? (
          <GroupedSection key="what" separated>
            {showsName ? (
              <FieldRow
                key="name"
                label={m(msg("Name"))}
                placeholder={suggestedWorkspaceName(form, project)}
                defaultValue={form.name}
                disabled={creating}
                autoFocus
                onChange={(name) => updateNewWorkspace({ name })}
              />
            ) : null}
            {showsProject ? (
              <ValueRow
                key="project"
                label={m(msg("Project"))}
                value={projectLabel(project)}
                chevron="down"
                disabled={creating}
                menu={
                  <MenuOverlay
                    accessibilityTitle={`${m(msg("Project"))}, ${project.title}`}
                    items={projects.map((entry) => ({
                      id: keyOf(entry),
                      title: projectLabel(entry),
                      group: "",
                      on: entry === project,
                    }))}
                    onSelect={(key) => {
                      const next = projects.find((entry) => keyOf(entry) === key);
                      if (next === undefined) return;
                      setError(null);
                      updateNewWorkspace({
                        project: { environmentId: next.environmentId, id: next.id },
                        baseBranch: "",
                        startFromOrigin: null,
                        existingWorktree: null,
                      });
                    }}
                  />
                }
              />
            ) : null}
          </GroupedSection>
        ) : null}
        {folderChoices.length > 1 ? (
          <GroupedSection key="folder" separated>
            <ValueRow
              key="folder"
              label={m(msg("Folder"))}
              value={folderLabels[form.folder]}
              chevron="down"
              disabled={creating}
              menu={
                <MenuOverlay
                  accessibilityTitle={`${m(msg("Folder"))}, ${folderLabels[form.folder]}`}
                  items={folderChoices.map((folder) => ({
                    id: folder,
                    title: folderLabels[folder],
                    group: "",
                    on: folder === form.folder,
                  }))}
                  onSelect={(id) => {
                    const folder = folderChoices.find((choice) => choice === id);
                    if (folder === undefined) return;
                    setError(null);
                    updateNewWorkspace({ folder });
                  }}
                />
              }
            />
            {form.folder === "existing_worktree" && (worktrees.list?.length ?? 0) > 0 ? (
              <ValueRow
                key="worktree"
                label={m(msg("Worktree"))}
                value={
                  form.existingWorktree
                    ? worktreeLabel(
                        form.existingWorktree.worktreePath,
                        form.existingWorktree.refName,
                      )
                    : m(msg("Choose a worktree"))
                }
                chevron="down"
                disabled={creating}
                menu={
                  <MenuOverlay
                    accessibilityTitle={m(msg("Worktree"))}
                    items={(worktrees.list ?? []).map(({ worktreePath, refName }) => ({
                      id: worktreePath,
                      title: worktreeLabel(worktreePath, refName),
                      subtitle: worktreePath,
                      group: "",
                      on: worktreePath === form.existingWorktree?.worktreePath,
                    }))}
                    onSelect={(path) => {
                      const picked = worktrees.list?.find(
                        ({ worktreePath }) => worktreePath === path,
                      );
                      if (picked === undefined) return;
                      setError(null);
                      updateNewWorkspace({
                        existingWorktree: picked,
                      });
                    }}
                  />
                }
              />
            ) : null}
          </GroupedSection>
        ) : null}
        {form.folder === "project" ? (
          <Note key="folder-note">
            {existing !== null
              ? m(msg`This folder is already the workspace ${{ name: existing.name }}.`)
              : branch !== null
                ? m(msg`On ${{ branch }}. You can switch it later from the workspace.`)
                : m(msg("Uses the project folder as it is."))}
          </Note>
        ) : form.folder === "existing_worktree" ? (
          existing !== null ? (
            <Note key="folder-note">
              {m(msg`This folder is already the workspace ${{ name: existing.name }}.`)}
            </Note>
          ) : (worktrees.list?.length ?? 0) === 0 ? (
            <Note key="folder-note" {...(worktrees.error === null ? {} : { tone: "danger" })}>
              {worktrees.error ??
                (worktrees.list === null
                  ? m(msg("Looking for worktrees…"))
                  : m(msg("This project has no other worktrees yet.")))}
            </Note>
          ) : null
        ) : (
          <GroupedSection key="new-worktree" separated>
            <ValueRow
              label={m(msg({ context: "label, the branch a new worktree starts from" })`From`)}
              value={form.baseBranch || m(msg("Choose branch"))}
              chevron="right"
              disabled={creating}
              onPress={() => {
                dismissKeyboard();
                navigation.push("NewWorkspaceBranch", undefined);
              }}
            />
            <FieldRow
              label={m(msg("New branch"))}
              placeholder={m(msg("feature-name"))}
              defaultValue={form.newBranch}
              verbatim
              disabled={creating}
              onChange={(newBranch) => updateNewWorkspace({ newBranch })}
            />
          </GroupedSection>
        )}
        {existing === null ? (
          <Note key="rules">
            {form.folder === "project"
              ? m(
                  msg`Chats in this workspace work in its folder and stay out of your thread inbox. Only you switch its branch. New threads in ${{ project: project.title }} start in their own worktrees.`,
                )
              : m(
                  msg(
                    "Chats in this workspace work in its folder and stay out of your thread inbox. Only you switch its branch.",
                  ),
                )}
          </Note>
        ) : null}
        {error === null ? null : (
          <Note key="error" tone="danger">
            {error}
          </Note>
        )}
        <Button
          key="submit"
          fullWidth
          tone="primary"
          label={
            existing !== null
              ? m(msg("Open workspace"))
              : creating && form.folder === "worktree"
                ? m(msg("Creating worktree…"))
                : m(msg("Create workspace"))
          }
          disabled={creating || (existing === null && input === null)}
          onPress={() => void submit()}
        />
      </SettingsPage>
    </View>
  );
}

/** The branch the new workspace's worktree starts from. */
export function NewWorkspaceBranchScreen() {
  const m = useMessages();
  const navigation = useNavigation();
  const { project, form } = useNewWorkspace();
  return (
    <BranchListPage
      environmentId={project?.environmentId ?? null}
      cwd={project?.workspaceRoot || null}
      title={m(msg("Base branch"))}
      startFromOrigin={{
        value: form.startFromOrigin,
        onChange: (startFromOrigin) => updateNewWorkspace({ startFromOrigin }),
      }}
      selected={form.baseBranch}
      onSelect={(branch) => {
        dismissKeyboard();
        updateNewWorkspace({ baseBranch: branch.name });
        navigation.goBack();
      }}
    />
  );
}
