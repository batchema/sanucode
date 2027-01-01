import { projectEntryNameProblem } from "@t3tools/client-runtime/project-entry-changes";
import { T, useGT, useMessages, Var } from "gt-react";
import { useId, useState } from "react";

import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";

export interface NewEntryRequest {
  readonly kind: "file" | "folder";
  /** The folder it goes in; "" is the project folder. */
  readonly folder: string;
}

export function NewEntryDialog({
  request,
  projectName,
  onCreate,
  onClose,
}: {
  request: NewEntryRequest;
  projectName: string;
  /** Resolves once the entry exists, or with the reason it does not. */
  onCreate: (name: string) => Promise<string | null>;
  onClose: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const id = useId();
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const location = request.folder === "" ? projectName : request.folder;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup className="sm:max-w-md">
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            if (creating) return;
            const trimmed = name.trim();
            const problem = projectEntryNameProblem(trimmed, { allowFolders: true }, m);
            if (problem) {
              setError(problem);
              return;
            }
            setCreating(true);
            void onCreate(trimmed).then((failure) => {
              setCreating(false);
              if (failure === null) onClose();
              else setError(failure);
            });
          }}
        >
          <DialogHeader>
            <DialogTitle>
              {request.kind === "file" ? <T>New file</T> : <T>New folder</T>}
            </DialogTitle>
            <DialogDescription>
              <T>
                In{" "}
                <bdi>
                  <Var>{location}</Var>
                </bdi>
                . Use “/” to add folders on the way.
              </T>
            </DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <Input
              id={`${id}-name`}
              aria-label={request.kind === "file" ? gt`File name` : gt`Folder name`}
              aria-invalid={error !== null}
              aria-describedby={error === null ? undefined : `${id}-error`}
              placeholder={request.kind === "file" ? gt`notes.md` : gt`drafts`}
              autoFocus
              dir="ltr"
              spellCheck={false}
              autoComplete="off"
              value={name}
              onChange={(event) => {
                setName(event.target.value);
                setError(null);
              }}
            />
            {error === null ? null : (
              <p id={`${id}-error`} role="alert" className="mt-2 text-destructive text-xs">
                {error}
              </p>
            )}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>
              <T>Cancel</T>
            </Button>
            <Button type="submit" disabled={creating}>
              <T>Create</T>
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
