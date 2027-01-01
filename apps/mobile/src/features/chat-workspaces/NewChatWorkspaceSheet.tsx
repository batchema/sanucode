import { useAtom, useAtomValue } from "@effect/atom-react";
import { useNavigation } from "@react-navigation/native";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { scheduledTaskBaseBranches } from "@t3tools/client-runtime/scheduled-task-worktree";
import {
  type NewWorkspaceForm,
  newWorkspaceInput,
  suggestedWorkspaceName,
  workspaceOfFolder,
  worktreeLabel,
} from "@t3tools/client-runtime/state/chat-workspaces";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { ChatWorkspaceId, EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { sanitizeNewRefName } from "@t3tools/shared/git";
import * as Atom from "effect/reactivity/Atom";
import * as Haptics from "expo-haptics";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Keyboard, View } from "react-native";

import { AppBar } from "../../components/ui/AppBar";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ListInputRow } from "../../components/ui/ListInputRow";
import { ListRow } from "../../components/ui/ListRow";
import { ListSection } from "../../components/ui/ListSection";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { SheetFormScrollView } from "../../components/ui/SheetFormScrollView";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { chatWorkspaceEnvironment, chatWorkspaceListed } from "../../state/chatWorkspaces";
import { useProjects } from "../../state/entities";
import { useDebouncedValue, usePaginatedBranches } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { useSavedEnvironmentLabels } from "../../state/use-remote-environment-registry";
import { vcsEnvironment } from "../../state/vcs";
import { useProjectsInSidebarOrder } from "../home/projects-in-sidebar-order";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";
import { SettingsSelectRow } from "../settings/components/SettingsSelectRow";
import { BranchPickerScreen } from "../threads/NewTaskContextPickerScreens";
import { useNewTaskProjectDefaults } from "../threads/use-new-task-project-defaults";

interface NewWorkspaceDraft extends Omit<NewWorkspaceForm, "startFromOrigin"> {
  /** Null takes the first project of the list. */
  readonly projectKey: string | null;
  /** Null follows the project's setting for new worktrees. */
  readonly startFromOrigin: boolean | null;
}

/** The open form, which its branch picker edits too. It goes away with them. */
const newWorkspaceDraftAtom = Atom.make<NewWorkspaceDraft>({
  projectKey: null,
  name: "",
  folder: "project",
  baseBranch: "",
  newBranch: "",
  startFromOrigin: null,
  existingWorktree: null,
}).pipe(Atom.withLabel("mobile:new-chat-workspace"));

const NO_LIFECYCLE_ATOM = Atom.make(false);

/** The form resolved against its project: what its fields show, and the request it makes. */
function useNewWorkspace() {
  const [draft, setDraft] = useAtom(newWorkspaceDraftAtom);
  const manageableIds = useAtomValue(chatWorkspaceEnvironment.manageableEnvironmentIdsAtom);
  const workspaces = useAtomValue(chatWorkspaceEnvironment.workspacesAtom);
  const projects = useProjectsInSidebarOrder(useProjects()).filter(
    (project) =>
      manageableIds.has(project.environmentId) && project.archivedAt == null && !project.isScratch,
  );
  const project =
    projects.find(
      ({ environmentId, id }) => scopedProjectKey(environmentId, id) === draft.projectKey,
    ) ??
    projects[0] ??
    null;
  const { projectSettings } = useNewTaskProjectDefaults(project);
  const status = useEnvironmentQuery(
    project === null
      ? null
      : vcsEnvironment.status({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        }),
  );
  const canWorktree = status.data?.isRepo !== false;
  // Older machines cannot open a workspace over a worktree that already exists.
  const canReopen = useAtomValue(
    project === null
      ? NO_LIFECYCLE_ATOM
      : chatWorkspaceEnvironment.lifecycleAtom(project.environmentId),
  );
  const branch = status.data?.refName ?? null;
  const folder =
    (draft.folder === "worktree" && !canWorktree) ||
    (draft.folder === "existing_worktree" && !canReopen)
      ? "project"
      : draft.folder;
  const worktrees = useEnvironmentQuery(
    project === null || folder !== "existing_worktree"
      ? null
      : chatWorkspaceEnvironment.worktrees({
          environmentId: project.environmentId,
          input: { projectId: project.id },
        }),
  );
  const choice =
    worktrees.data?.worktrees.find(
      ({ worktreePath }) => worktreePath === draft.existingWorktree?.worktreePath,
    ) ?? null;
  const form: NewWorkspaceForm = {
    ...draft,
    folder,
    baseBranch: draft.baseBranch || (branch ?? ""),
    startFromOrigin: draft.startFromOrigin ?? projectSettings.settings.newWorktreesStartFromOrigin,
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
  const projectKey = project && scopedProjectKey(project.environmentId, project.id);
  // An edited form keeps its project when the list's order changes.
  const change = (patch: Partial<NewWorkspaceDraft>) =>
    setDraft((current) => ({ ...current, projectKey, ...patch }));
  return { projects, project, branch, canWorktree, canReopen, worktrees, form, existing, change };
}

export function NewChatWorkspaceSheet() {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const environmentLabels = useSavedEnvironmentLabels();
  const createWorkspace = useAtomCommand(chatWorkspaceEnvironment.create, {
    reportFailure: false,
  });
  const { projects, project, branch, canWorktree, canReopen, worktrees, form, existing, change } =
    useNewWorkspace();
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const edit = (patch: Partial<NewWorkspaceDraft>) => {
    setError(null);
    change(patch);
  };
  const input = project && newWorkspaceInput(form, project);
  // Replaces the sheet with the page.
  const open = (environmentId: EnvironmentId, id: ChatWorkspaceId) =>
    selectDetail({
      name: "ChatWorkspace",
      params: { environmentId: String(environmentId), workspaceId: String(id) },
    });
  const submit = async () => {
    Keyboard.dismiss();
    if (existing) return open(existing.environmentId, existing.id);
    if (!project || !input || creating) return;
    const { environmentId } = project;
    setError(null);
    setCreating(true);
    const result = await createWorkspace({ environmentId, input });
    if (result._tag !== "Success") {
      setCreating(false);
      if (!isAtomCommandInterrupted(result)) {
        setError(
          errorDisplayMessage(squashAtomCommandFailure(result), m) ??
            gt`Could not update the workspace`,
        );
      }
      return;
    }
    const { id } = result.value.workspace;
    await chatWorkspaceListed(environmentId, id);
    setCreating(false);
    // Someone who left the sheet meanwhile stays where they went.
    if (navigation.isFocused()) open(environmentId, id);
  };
  const severalMachines = new Set(projects.map((entry) => entry.environmentId)).size > 1;
  const folderChoices = (["project", "existing_worktree", "worktree"] as const).filter(
    (folder) =>
      folder === "project" ||
      (folder === "worktree" && canWorktree) ||
      (folder === "existing_worktree" && canReopen),
  );
  const folderLabels: Record<NewWorkspaceForm["folder"], string> = {
    project: gt`Project folder`,
    existing_worktree: gt`Existing worktree`,
    worktree: gt`New worktree`,
  };

  return (
    <View className="flex-1 bg-sheet" collapsable={false}>
      <AppBar title={gt`New workspace`} onClose={() => navigation.goBack()} hideBottomBorder />
      <ScreenContent avoidsKeyboard>
        <SheetFormScrollView>
          <Text textRole="footnote" className="px-4 text-foreground-muted">
            <T>A place to work on documents with agents beside you.</T>
          </Text>
          {project === null ? (
            <Text textRole="body" className="px-4 text-foreground">
              <T>Add a project first.</T>
            </Text>
          ) : (
            <>
              {existing && projects.length === 1 ? null : (
                <ListSection separated>
                  {existing ? null : (
                    <ListInputRow
                      key="name"
                      label={gt`Name`}
                      placeholder={suggestedWorkspaceName(form, project)}
                      value={form.name}
                      autoFocus
                      disabled={creating}
                      onChangeText={(name) => edit({ name })}
                    />
                  )}
                  {projects.length === 1 ? null : (
                    <SettingsSelectRow
                      key="project"
                      label={gt`Project`}
                      value={project.title}
                      actions={
                        creating
                          ? []
                          : projects.map((entry) => ({
                              id: scopedProjectKey(entry.environmentId, entry.id),
                              title: entry.title,
                              subtitle: severalMachines
                                ? environmentLabels.get(entry.environmentId)
                                : undefined,
                              state: entry === project ? "on" : "off",
                            }))
                      }
                      onSelect={(projectKey) =>
                        edit({
                          projectKey,
                          baseBranch: "",
                          startFromOrigin: null,
                          existingWorktree: null,
                        })
                      }
                    />
                  )}
                </ListSection>
              )}
              <View className="gap-3">
                {canWorktree || canReopen ? (
                  <ListSection separated>
                    <SettingsSelectRow
                      key="folder"
                      label={gt`Folder`}
                      value={folderLabels[form.folder]}
                      actions={
                        creating
                          ? []
                          : folderChoices.map((folder) => ({
                              id: folder,
                              title: folderLabels[folder],
                              state: folder === form.folder ? "on" : "off",
                            }))
                      }
                      onSelect={(folder) => {
                        const next = folderChoices.find((choice) => choice === folder);
                        if (next) edit({ folder: next });
                      }}
                    />
                    {form.folder === "existing_worktree" &&
                    (worktrees.data?.worktrees.length ?? 0) > 0 ? (
                      <SettingsSelectRow
                        key="worktree"
                        label={gt`Worktree`}
                        value={
                          form.existingWorktree
                            ? worktreeLabel(
                                form.existingWorktree.worktreePath,
                                form.existingWorktree.refName,
                              )
                            : gt`Choose a worktree`
                        }
                        actions={
                          creating
                            ? []
                            : (worktrees.data?.worktrees ?? []).map(
                                ({ worktreePath, refName }) => ({
                                  id: worktreePath,
                                  title: worktreeLabel(worktreePath, refName),
                                  subtitle: worktreePath,
                                  state:
                                    worktreePath === form.existingWorktree?.worktreePath
                                      ? "on"
                                      : "off",
                                }),
                              )
                        }
                        onSelect={(path) => {
                          const picked = worktrees.data?.worktrees.find(
                            ({ worktreePath }) => worktreePath === path,
                          );
                          if (picked) {
                            edit({
                              existingWorktree: picked,
                            });
                          }
                        }}
                      />
                    ) : null}
                  </ListSection>
                ) : null}
                {form.folder === "project" ? (
                  <Text textRole="footnote" className="px-4 text-foreground-muted">
                    {existing
                      ? gt`This folder is already the workspace ${{ name: existing.name }}.`
                      : branch !== null
                        ? gt`On ${{ branch }}. You can switch it later from the workspace.`
                        : gt`Uses the project folder as it is.`}
                  </Text>
                ) : form.folder === "existing_worktree" ? (
                  existing ? (
                    <Text textRole="footnote" className="px-4 text-foreground-muted">
                      {gt`This folder is already the workspace ${{ name: existing.name }}.`}
                    </Text>
                  ) : (worktrees.data?.worktrees.length ?? 0) === 0 ? (
                    <Text
                      textRole="footnote"
                      className="px-4 text-foreground-muted"
                      selectable={worktrees.error !== null}
                    >
                      {worktrees.data === null && worktrees.error === null
                        ? gt`Looking for worktrees…`
                        : (worktrees.error ?? gt`This project has no other worktrees yet.`)}
                    </Text>
                  ) : null
                ) : (
                  <ListSection separated>
                    <ListRow
                      key="from"
                      label={gt({ context: "label, the branch a new worktree starts from" })`From`}
                      detail={form.baseBranch || gt`Choose branch`}
                      disabled={creating}
                      onPress={() => {
                        Keyboard.dismiss();
                        navigation.navigate("NewChatWorkspaceBranch");
                      }}
                    />
                    <ListInputRow
                      key="branch"
                      label={gt`New branch`}
                      placeholder={gt`feature-name`}
                      value={form.newBranch}
                      keyboard="verbatim"
                      disabled={creating}
                      onChangeText={(newBranch) => edit({ newBranch })}
                    />
                  </ListSection>
                )}
              </View>
              {existing ? null : (
                <Text textRole="footnote" className="px-4 text-foreground-muted">
                  {form.folder === "project"
                    ? gt`Chats in this workspace work in its folder and stay out of your thread inbox. Only you switch its branch. New threads in ${{ project: project.title }} start in their own worktrees.`
                    : gt`Chats in this workspace work in its folder and stay out of your thread inbox. Only you switch its branch.`}
                </Text>
              )}
              {error === null ? null : (
                <Text
                  textRole="footnote"
                  accessibilityRole="alert"
                  accessibilityLiveRegion="polite"
                  className="px-4 text-danger-foreground"
                  selectable
                >
                  {error}
                </Text>
              )}
              <Button
                fullWidth
                tone="primary"
                label={
                  existing
                    ? gt`Open workspace`
                    : creating && form.folder === "worktree"
                      ? gt`Creating worktree…`
                      : gt`Create workspace`
                }
                loading={creating}
                disabled={creating || (existing === null && input === null)}
                onPress={() => void submit()}
              />
            </>
          )}
        </SheetFormScrollView>
      </ScreenContent>
    </View>
  );
}

/** The branch the new workspace's worktree starts from. */
export function NewChatWorkspaceBranchScreen() {
  const gt = useGT();
  const navigation = useNavigation();
  const { project, form, change } = useNewWorkspace();
  const [query, setQuery] = useState("");
  const debouncedQuery = useDebouncedValue(query, 150);
  const branches = usePaginatedBranches({
    environmentId: project?.environmentId ?? null,
    cwd: project?.workspaceRoot ?? null,
    query: sanitizeNewRefName(debouncedQuery),
  });
  return (
    <BranchPickerScreen
      title={gt`Base branch`}
      project={project}
      branches={scheduledTaskBaseBranches(branches.refs, query)}
      selectedBranchName={form.baseBranch}
      query={query}
      onQueryChange={setQuery}
      loading={
        query.trim() !== debouncedQuery.trim() || (branches.isPending && branches.data === null)
      }
      error={branches.error}
      refreshing={branches.isFetchingNextPage}
      hasMore={branches.data?.nextCursor != null}
      onRefresh={branches.refresh}
      onLoadMore={branches.loadNext}
      onSelect={(branch) => {
        void Haptics.selectionAsync();
        change({ baseBranch: branch.name });
        navigation.goBack();
      }}
      onClose={() => navigation.goBack()}
      worktree={{
        startFromOrigin: form.startFromOrigin,
        onChangeStartFromOrigin: (startFromOrigin) => change({ startFromOrigin }),
      }}
    />
  );
}
