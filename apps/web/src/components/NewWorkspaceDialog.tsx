import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { useRouter } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import { GitBranchIcon, ShieldCheckIcon } from "lucide-react";
import { useId, useState } from "react";

import { useNewThreadHandler } from "../hooks/useHandleNewThread";
import { openWorkspace, startWorkspaceChat } from "../lib/workspaces";
import { finishNewWorkspace } from "../newWorkspaceDialogStore";
import { rightPanelCheckoutKey, useRightPanelStore } from "../rightPanelStore";
import { useProjects, useQuietThreadShells } from "../state/entities";
import { useEnvironmentQuery } from "../state/query";
import { useAtomCommand } from "../state/use-atom-command";
import { vcsEnvironment } from "../state/vcs";
import { sanitizeNewRefName, toBranchActionErrorMessage } from "./BranchToolbar.logic";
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

type Folder = "project" | "worktree";

export function NewWorkspaceDialog(props: { readonly initialProjectKey: string | null }) {
  const gt = useGT();
  const messages = useMessages();
  const id = useId();
  const router = useRouter();
  const handleNewThread = useNewThreadHandler();
  const projects = useProjects();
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
  const [name, setName] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const createWorktree = useAtomCommand(vcsEnvironment.createWorktree, { reportFailure: false });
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
  const rootCheckout = project
    ? rightPanelCheckoutKey(project.environmentId, project.workspaceRoot)
    : null;
  const rootWorkspace = rootCheckout === null ? undefined : workspaces[rootCheckout];
  const newBranch = sanitizeNewRefName(branchName);
  const suggestedName =
    folder === "worktree" && newBranch !== "" ? newBranch : (project?.title ?? "");
  const canSubmit =
    project !== undefined &&
    !pending &&
    (folder === "project" || (base !== "" && newBranch !== ""));

  const submit = async () => {
    if (!project || !canSubmit) return;
    setError(null);
    if (folder === "project" && rootWorkspace && rootCheckout !== null) {
      finishNewWorkspace();
      await openWorkspace({
        router,
        handleNewThread,
        checkout: rootCheckout,
        workspace: rootWorkspace,
        project,
        threads,
      });
      return;
    }
    let cwd = project.workspaceRoot;
    if (folder === "worktree") {
      setPending(true);
      const result = await createWorktree({
        environmentId: project.environmentId,
        input: {
          cwd: project.workspaceRoot,
          refName: startFromOrigin ? `origin/${base}` : base,
          newRefName: newBranch,
          path: null,
        },
      });
      setPending(false);
      if (result._tag !== "Success") {
        if (!isAtomCommandInterrupted(result)) {
          setError(toBranchActionErrorMessage(squashAtomCommandFailure(result), messages));
        }
        return;
      }
      cwd = result.value.worktree.path;
    }
    const store = useRightPanelStore.getState();
    const checkout = store.startWorkspace({
      environmentId: project.environmentId,
      projectId: project.id,
      cwd,
      name: name.trim() || suggestedName,
    });
    const workspace = useRightPanelStore.getState().workspacesByCheckout[checkout];
    finishNewWorkspace();
    if (workspace) await startWorkspaceChat(handleNewThread, checkout, workspace, project);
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
              {folder === "project" && rootWorkspace ? null : (
                <Label className="flex min-w-0 flex-col items-stretch" htmlFor={`${id}-name`}>
                  <span>
                    <T>Name</T>
                  </span>
                  <Input
                    id={`${id}-name`}
                    autoFocus
                    value={name}
                    placeholder={suggestedName}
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
                  value={[folder]}
                  onValueChange={(next) => {
                    const value = next[0];
                    if (value === "project" || value === "worktree") setFolder(value);
                    setError(null);
                  }}
                >
                  <Toggle value="project">
                    <T>Project folder</T>
                  </Toggle>
                  <Toggle value="worktree">
                    <T>New worktree</T>
                  </Toggle>
                </ToggleGroup>
              </div>
              {folder === "project" ? (
                <p className="flex items-start gap-1.5 text-muted-foreground text-sm">
                  <GitBranchIcon className="mt-0.75 size-3.5 shrink-0" />
                  <span className="min-w-0">
                    {rootWorkspace ? (
                      <T>
                        This folder is already the workspace <Var>{rootWorkspace.name}</Var>.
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
                  {project ? (
                    <T>
                      Chats in this workspace work in its folder and stay out of your thread inbox.
                      Only you switch its branch. New threads in <Var>{project.title}</Var> start in
                      their own worktrees.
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
              {folder === "project" && rootWorkspace ? (
                <T>Open workspace</T>
              ) : pending ? (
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
            if (trimmed === "") return;
            useRightPanelStore.getState().renameWorkspace(props.checkout, trimmed);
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
