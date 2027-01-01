import { useAtomValue } from "@effect/atom-react";
import {
  newWorkspaceInput,
  type NewWorkspaceForm,
  suggestedWorkspaceName,
} from "@t3tools/client-runtime/state/chat-workspaces";
import { isAtomCommandInterrupted } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { FolderGit2Icon, GitBranchIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useState } from "react";

import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { openWorkspace, renameWorkspace } from "../lib/workspaces";
import { finishNewWorkspace } from "../newWorkspaceDialogStore";
import { rightPanelCheckoutKey, useRightPanelStore } from "../rightPanelStore";
import { chatWorkspaceEnvironment, toPanelWorkspace } from "../state/chatWorkspaces";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { formatEnvironmentQueryError, useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { vcsEnvironment } from "../state/vcs";
import { formatWorktreePathForDisplay } from "../worktreeCleanup";
import { Button } from "./ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "./ui/dialog";
import { Input } from "./ui/input";
import { Label } from "./ui/label";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "./ui/select";
import { Toggle, ToggleGroup } from "./ui/toggle-group";
import { WorktreeBaseBranchPicker } from "./WorktreeBaseBranchPicker";

type Folder = NewWorkspaceForm["folder"];
const isFolder = (value: unknown): value is Folder =>
  value === "project" || value === "worktree" || value === "existing_worktree";

export function NewWorkspaceDialog(props: { readonly initialProjectKey: string | null }) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();
  const manageableIds = useAtomValue(chatWorkspaceEnvironment.manageableEnvironmentIdsAtom);
  const projects = useProjects().filter((entry) => manageableIds.has(entry.environmentId));
  const threads = useQuietThreadShells();
  const workspaces = useRightPanelStore((state) => state.workspacesByCheckout);
  const [projectKey, setProjectKey] = useState(
    props.initialProjectKey ??
      (projects[0] ? `${projects[0].environmentId}:${projects[0].id}` : null),
  );
  const project = projects.find((entry) => `${entry.environmentId}:${entry.id}` === projectKey);
  const [folder, setFolder] = useState<Folder>("project");
  const [baseBranch, setBaseBranch] = useState("");
  const [startFromOrigin, setStartFromOrigin] = useState(false);
  const [branchName, setBranchName] = useState("");
  const [existingPath, setExistingPath] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createWorkspace = useAtomCommand(chatWorkspaceEnvironment.create, {
    reportFailure: false,
  });
  const rootStatus = useEnvironmentQuery(
    project
      ? vcsEnvironment.status({
          environmentId: project.environmentId,
          input: { cwd: project.workspaceRoot },
        })
      : null,
  );
  const rootBranch = rootStatus.data?.refName ?? null;
  const base = baseBranch === "" ? (rootBranch ?? "") : baseBranch;
  const lifecycle = useAtomValue(
    chatWorkspaceEnvironment.lifecycleAtom(project?.environmentId ?? ("" as EnvironmentId)),
  );
  const canOpenExisting = project !== undefined && lifecycle;
  const shownFolder = folder === "existing_worktree" && !canOpenExisting ? "project" : folder;
  const worktreeList = useEnvironmentQuery(
    project && shownFolder === "existing_worktree"
      ? chatWorkspaceEnvironment.worktrees({
          environmentId: project.environmentId,
          input: { projectId: project.id },
        })
      : null,
  );
  const worktrees = worktreeList.data?.worktrees ?? [];
  const existingWorktree = worktrees.find((entry) => entry.worktreePath === existingPath) ?? null;
  const rootCheckout = project
    ? rightPanelCheckoutKey(project.environmentId, project.workspaceRoot)
    : null;
  // A folder holds one workspace, so picking one that has it opens it instead.
  const folderWorkspace =
    shownFolder === "project"
      ? rootCheckout === null
        ? undefined
        : workspaces[rootCheckout]
      : shownFolder === "existing_worktree" && existingWorktree?.workspaceId
        ? Object.values(workspaces).find(
            (workspace) =>
              workspace.environmentId === project?.environmentId &&
              workspace.id === existingWorktree.workspaceId,
          )
        : undefined;
  const form = {
    name,
    folder: shownFolder,
    baseBranch: base,
    newBranch: branchName,
    startFromOrigin,
    existingWorktree,
  };
  const input = project ? newWorkspaceInput(form, project) : null;
  const canSubmit = input !== null && !pending;

  const submit = async () => {
    if (!project || !input || pending) return;
    setError(null);
    if (folderWorkspace) {
      finishNewWorkspace();
      await openWorkspace({
        router,
        handleNewThread,
        workspace: folderWorkspace,
        project,
        threads,
      });
      return;
    }
    setPending(true);
    const result = await createWorkspace({
      environmentId: project.environmentId,
      input,
    });
    setPending(false);
    if (result._tag !== "Success") {
      if (!isAtomCommandInterrupted(result)) {
        setError(formatEnvironmentQueryError(result.cause, messages));
      }
      return;
    }
    const workspace = toPanelWorkspace(
      { ...result.value.workspace, environmentId: project.environmentId },
      project.workspaceRoot,
    );
    useRightPanelStore.getState().startWorkspace(workspace);
    finishNewWorkspace();
    await openWorkspace({ router, handleNewThread, workspace, project, threads });
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finishNewWorkspace();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>New workspace</T>
            </DialogTitle>
            <DialogDescription>
              <T>A place to work on documents with agents beside you.</T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <div className="flex flex-col gap-4">
              {folderWorkspace ? null : (
                <Label className="flex min-w-0 flex-col items-stretch" htmlFor={`${id}-name`}>
                  <span>
                    <T>Name</T>
                  </span>
                  <Input
                    id={`${id}-name`}
                    autoFocus
                    value={name}
                    placeholder={project ? suggestedWorkspaceName(form, project) : undefined}
                    onChange={(event) => setName(event.target.value)}
                  />
                </Label>
              )}
              {projects.length > 1 ? (
                <div className="flex min-w-0 flex-col gap-2">
                  <Label htmlFor={`${id}-project`}>
                    <T>Project</T>
                  </Label>
                  <Select
                    value={projectKey}
                    onValueChange={(value) => {
                      if (typeof value === "string") setProjectKey(value);
                      setBaseBranch("");
                      setExistingPath(null);
                    }}
                    items={projects.map((entry) => ({
                      value: `${entry.environmentId}:${entry.id}`,
                      label: entry.title,
                    }))}
                  >
                    <SelectTrigger id={`${id}-project`} className="min-w-0">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectPopup>
                      {projects.map((entry) => (
                        <SelectItem
                          key={`${entry.environmentId}:${entry.id}`}
                          value={`${entry.environmentId}:${entry.id}`}
                        >
                          {entry.title}
                        </SelectItem>
                      ))}
                    </SelectPopup>
                  </Select>
                </div>
              ) : null}
              <div className="flex min-w-0 flex-col gap-2">
                <Label>
                  <T>Folder</T>
                </Label>
                <ToggleGroup
                  aria-label={gt`Folder`}
                  className="w-full *:flex-1"
                  value={[shownFolder]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (isFolder(value)) setFolder(value);
                    setError(null);
                  }}
                >
                  <Toggle value="project">
                    <T>Project folder</T>
                  </Toggle>
                  {canOpenExisting ? (
                    <Toggle value="existing_worktree">
                      <T>Existing worktree</T>
                    </Toggle>
                  ) : null}
                  <Toggle value="worktree">
                    <T>New worktree</T>
                  </Toggle>
                </ToggleGroup>
              </div>
              {shownFolder === "existing_worktree" && project ? (
                <div className="flex min-w-0 flex-col gap-2">
                  <Label htmlFor={`${id}-worktree`}>
                    <T>Worktree</T>
                  </Label>
                  {worktrees.length > 0 ? (
                    <Select
                      value={existingPath}
                      onValueChange={(value) => {
                        if (typeof value === "string") setExistingPath(value);
                        setError(null);
                      }}
                      items={worktrees.map((entry) => ({
                        value: entry.worktreePath,
                        label: entry.refName ?? formatWorktreePathForDisplay(entry.worktreePath),
                      }))}
                    >
                      <SelectTrigger id={`${id}-worktree`} className="min-w-0">
                        <SelectValue placeholder={gt`Choose a worktree`} />
                      </SelectTrigger>
                      <SelectPopup>
                        {worktrees.map((entry) => (
                          <SelectItem key={entry.worktreePath} value={entry.worktreePath}>
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate font-mono text-xs">
                                {entry.refName ?? <T>Detached checkout</T>}
                              </span>
                              <span className="truncate text-muted-foreground text-xs" dir="ltr">
                                {formatWorktreePathForDisplay(entry.worktreePath)}
                              </span>
                            </span>
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  ) : (
                    <p className="flex items-start gap-1.5 text-muted-foreground text-sm">
                      <FolderGit2Icon className="mt-0.75 size-3.5 shrink-0" />
                      <span className="min-w-0">
                        {worktreeList.isPending ? (
                          <T>Looking for worktrees…</T>
                        ) : worktreeList.error ? (
                          worktreeList.error
                        ) : (
                          <T>This project has no other worktrees yet.</T>
                        )}
                      </span>
                    </p>
                  )}
                  {folderWorkspace ? (
                    <p className="text-muted-foreground text-sm">
                      <T>
                        This folder is already the workspace <Var>{folderWorkspace.name}</Var>.
                      </T>
                    </p>
                  ) : null}
                </div>
              ) : shownFolder === "project" ? (
                <p className="flex items-start gap-1.5 text-muted-foreground text-sm">
                  <GitBranchIcon className="mt-0.75 size-3.5 shrink-0" />
                  <span className="min-w-0">
                    {folderWorkspace ? (
                      <T>
                        This folder is already the workspace <Var>{folderWorkspace.name}</Var>.
                      </T>
                    ) : rootBranch ? (
                      <T>
                        On{" "}
                        <Var>
                          <span className="font-mono">{rootBranch}</span>
                        </Var>
                        . You can switch it later from the workspace.
                      </T>
                    ) : (
                      <T>Uses the project folder as it is.</T>
                    )}
                  </span>
                </p>
              ) : project ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="flex min-w-0 flex-col gap-2">
                    <Label htmlFor={`${id}-base`}>
                      <T>From</T>
                    </Label>
                    <WorktreeBaseBranchPicker
                      id={`${id}-base`}
                      environmentId={project.environmentId}
                      cwd={project.workspaceRoot}
                      value={base}
                      onValueChange={setBaseBranch}
                      startFromOrigin={startFromOrigin}
                      onStartFromOriginChange={setStartFromOrigin}
                    />
                  </div>
                  <Label className="flex min-w-0 flex-col items-stretch" htmlFor={`${id}-branch`}>
                    <span>
                      <T>New branch</T>
                    </span>
                    <Input
                      id={`${id}-branch`}
                      value={branchName}
                      placeholder={gt`feature-name`}
                      onChange={(event) => setBranchName(event.target.value)}
                    />
                  </Label>
                </div>
              ) : null}
              <div className="flex gap-2.5 rounded-lg border bg-muted/40 p-3 text-sm">
                <ShieldCheckIcon className="mt-0.5 size-4 shrink-0 text-success" />
                <p>
                  {project && shownFolder === "project" ? (
                    <T>
                      Chats in this workspace work in its folder and stay out of your thread inbox.
                      Only you switch its branch. New threads in <Var>{project.title}</Var> start in
                      their own worktrees.
                    </T>
                  ) : project ? (
                    <T>
                      Chats in this workspace work in its folder and stay out of your thread inbox.
                      Only you switch its branch.
                    </T>
                  ) : (
                    <T>Add a project first.</T>
                  )}
                </p>
              </div>
              {error ? (
                <p role="alert" className="text-destructive text-sm">
                  {error}
                </p>
              ) : null}
            </div>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={finishNewWorkspace}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={!canSubmit}>
              {folderWorkspace ? (
                <T>Open workspace</T>
              ) : pending && shownFolder === "worktree" ? (
                <T>Creating worktree…</T>
              ) : (
                <T>Create workspace</T>
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

export function RenameWorkspaceDialog(props: { readonly checkout: string }) {
  const id = useId();
  const workspace = useRightPanelStore((state) => state.workspacesByCheckout[props.checkout]);
  const [name, setName] = useState(workspace?.name ?? "");
  const trimmed = name.trim();
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) finishNewWorkspace();
      }}
    >
      <DialogPopup className="sm:max-w-sm">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (trimmed === "" || !workspace) return;
            void renameWorkspace(workspace, trimmed);
            finishNewWorkspace();
          }}
        >
          <DialogHeader>
            <DialogTitle>
              <T>Rename workspace</T>
            </DialogTitle>
          </DialogHeader>
          <DialogPanel>
            <Label className="flex min-w-0 flex-col items-stretch" htmlFor={`${id}-name`}>
              <span>
                <T>Name</T>
              </span>
              <Input
                id={`${id}-name`}
                autoFocus
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Label>
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={finishNewWorkspace}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={trimmed === "" || workspace === undefined}>
              <T>Rename</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
