import { useAtomValue } from "@effect/atom-react";
import { lazy, Suspense, useEffect } from "react";

import { finishCustomSnooze, useCustomSnoozeRequest } from "./customSnoozeDialogStore";
import { finishNewWorkspace, useNewWorkspaceRequest } from "../newWorkspaceDialogStore";
import { DialogWindow } from "./DialogWindow";
import { mcpAppDialogRequestAtom } from "./mcp/useInAnotherAppDialogStore";

const LazyCustomSnoozeDialog = lazy(() =>
  import("./CustomSnoozeDialog").then((module) => ({ default: module.CustomSnoozeDialog })),
);
const LazyNewWorkspaceDialog = lazy(() =>
  import("./NewWorkspaceDialog").then((module) => ({ default: module.NewWorkspaceDialog })),
);
const LazyRenameWorkspaceDialog = lazy(() =>
  import("./NewWorkspaceDialog").then((module) => ({ default: module.RenameWorkspaceDialog })),
);
const LazyUseInAnotherAppDialog = lazy(() =>
  import("./mcp/UseInAnotherAppDialog").then((module) => ({
    default: module.UseInAnotherAppDialog,
  })),
);

export function CustomSnoozeDialogHost() {
  const request = useCustomSnoozeRequest((state) => state.request);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- resolves any pending snooze request promise with null when the dialog host unmounts
  useEffect(() => () => finishCustomSnooze(null), []);
  if (!request) return null;
  return (
    <DialogWindow onWindowClosed={() => finishCustomSnooze(null)}>
      <Suspense fallback={null}>
        <LazyCustomSnoozeDialog />
      </Suspense>
    </DialogWindow>
  );
}

/** Hosted once at the root, so Cmd-K and Settings can open it from anywhere. */
export function UseInAnotherAppDialogHost() {
  const request = useAtomValue(mcpAppDialogRequestAtom);
  if (request === null) return null;
  return (
    <Suspense fallback={null}>
      <LazyUseInAnotherAppDialog requested={request.environmentId} />
    </Suspense>
  );
}

export function NewWorkspaceDialogHost() {
  const request = useNewWorkspaceRequest((state) => state.request);
  if (!request) return null;
  return (
    <DialogWindow onWindowClosed={finishNewWorkspace}>
      <Suspense fallback={null}>
        {request.kind === "rename" ? (
          <LazyRenameWorkspaceDialog checkout={request.checkout} />
        ) : (
          <LazyNewWorkspaceDialog
            initialProjectKey={
              request.projectRef
                ? `${request.projectRef.environmentId}:${request.projectRef.projectId}`
                : null
            }
          />
        )}
      </Suspense>
    </DialogWindow>
  );
}
