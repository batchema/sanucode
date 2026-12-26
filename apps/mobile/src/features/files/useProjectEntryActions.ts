import {
  projectEntryChangeErrorMessage,
  projectEntryChangeForName,
  type ProjectEntryNameRequest,
} from "@t3tools/client-runtime/project-entry-changes";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ProjectEntryChange } from "@t3tools/contracts/project";
import { useGT, useMessages } from "gt-react-native";

import type { AppBarMenu } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";

export type ProjectEntryActions = ReturnType<typeof useProjectEntryActions>;

/**
 * New file, New folder, Rename and Delete for workspace entries, or null when this connection
 * cannot write files or `cwd` is a host folder outside the project, where the server changes nothing.
 */
export function useProjectEntryActions(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly projectName: string;
  readonly hostFolder?: boolean;
  /** Runs after a change is made. */
  readonly onChange: (change: ProjectEntryChange) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const canWrite = useEnvironmentScope(input.environmentId, AuthFilesystemWriteScope);
  const changeEntry = useAtomCommand(projectEnvironment.changeEntry, { reportFailure: false });
  const { environmentId, cwd } = input;
  if (!canWrite || input.hostFolder === true || environmentId === null || cwd === null) {
    return null;
  }

  /** Resolves with null once the change is made, or with the reason it was not. */
  const run = async (change: ProjectEntryChange): Promise<string | null> => {
    const result = await changeEntry({ environmentId, input: { cwd, change } });
    if (result._tag === "Success") {
      input.onChange(change);
      return null;
    }
    if (isAtomCommandInterrupted(result)) return null;
    return projectEntryChangeErrorMessage(squashAtomCommandFailure(result), m);
  };

  // A problem with the name, or the server's refusal, asks again with the typed name kept.
  const promptForName = (
    request: ProjectEntryNameRequest,
    initialValue: string,
    message?: string,
  ) => {
    const isFolder = request._tag === "createFolder";
    void Dialog.prompt({
      title:
        request._tag === "rename"
          ? gt({ context: "title, renames a file or folder" })`Rename`
          : isFolder
            ? gt`New folder`
            : gt`New file`,
      message:
        message ??
        (request._tag === "rename"
          ? undefined
          : gt`In ${{ location: request.folder || input.projectName }}. Use “/” to add folders on the way.`),
      placeholder: request._tag === "rename" ? undefined : isFolder ? gt`drafts` : gt`notes.md`,
      initialValue,
      confirmText:
        request._tag === "rename"
          ? gt({ context: "verb, confirms renaming a file or folder" })`Rename`
          : gt({ context: "verb, creates a file or folder" })`Create`,
      onConfirm: (name) => {
        const next = projectEntryChangeForName(request, name, m);
        if (next === null) return;
        if ("problem" in next) {
          promptForName(request, name, next.problem);
          return;
        }
        void run(next.change).then((failure) => {
          if (failure !== null) promptForName(request, name, failure);
        });
      },
    });
  };

  const create = (kind: "createFile" | "createFolder", folder: string) =>
    promptForName({ _tag: kind, folder }, "");
  const newEntryMenu: AppBarMenu = {
    title: gt({ context: "menu title, creates a file or folder" })`New`,
    icon: "plus",
    items: [
      {
        id: "new-file",
        title: gt`New file…`,
        icon: "doc.badge.plus",
        onPress: () => create("createFile", ""),
      },
      {
        id: "new-folder",
        title: gt`New folder…`,
        icon: "folder.badge.plus",
        onPress: () => create("createFolder", ""),
      },
    ],
  };

  return {
    create,
    /** A header menu that creates entries in the project folder. */
    newEntryMenu,
    rename: (relativePath: string) =>
      promptForName(
        { _tag: "rename", relativePath },
        relativePath.slice(relativePath.lastIndexOf("/") + 1),
      ),
    delete: (relativePath: string, isFolder: boolean) => {
      const name = relativePath.slice(relativePath.lastIndexOf("/") + 1);
      void Dialog.confirm({
        title: isFolder
          ? gt`Delete the folder “${{ name }}” and everything in it?`
          : gt`Delete “${{ name }}”?`,
        message: gt`This cannot be undone.`,
        confirmText: gt({ context: "verb, confirms deleting a file or folder" })`Delete`,
        destructive: true,
        onConfirm: () =>
          void run({ _tag: "delete", relativePath }).then((failure) => {
            if (failure !== null) Dialog.alert(gt`Could not delete`, failure);
          }),
      });
    },
  };
}
