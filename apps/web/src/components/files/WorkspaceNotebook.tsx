import * as Schema from "effect/Schema";
import { useState, type ReactNode } from "react";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, PlayIcon, RotateCcwIcon, SquareIcon, CpuIcon } from "lucide-react";
import { type NotebookInput, isNotebookError } from "@t3tools/contracts/project";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { projectEnvironment } from "~/state/projects";
import { useAtom } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { useAtomCommand } from "~/state/use-atom-command";
import { FileSurfaceAction, FileSurfaceNotice } from "./fileSurfaceChrome";
import {
  acquireFileSaveSession,
  changeFileSaveSession,
  useFileSaveSession,
  type FileSaveTarget,
  type FilePendingListener,
} from "./fileSaveSessions";
import { getProjectFileContents, setProjectFileQueryData } from "./projectFilesQueryState";
import NotebookPreview from "./NotebookPreview";
import { matchesNotebookCell, updateNotebookCell } from "./notebookEdit";
import { openNotebook } from "./extendedDocumentPreview";

const activeRun = Atom.family((_key: string) =>
  Atom.make<{ index: number; stop: AbortController } | null>(null),
);

type Props = FileSaveTarget & {
  contents: string;
  onPendingChange: FilePendingListener;
  children: ReactNode;
};

function parse(contents: string) {
  try {
    const notebook = openNotebook(new TextEncoder().encode(contents).buffer);
    return notebook.type === "notebook" && /^python[\d.]*$/i.test(notebook.language)
      ? notebook
      : null;
  } catch {
    return null;
  }
}

export default function WorkspaceNotebook(props: Props) {
  const notebook = parse(props.contents);
  return notebook ? <Editor {...props} notebook={notebook} /> : props.children;
}

function label(python: string) {
  const parts = python.split(/[\\/]/);
  return (parts.at(-3) === ".venv" ? parts.at(-4) : parts.at(-3)) || python;
}

function Editor({
  environmentId,
  cwd,
  relativePath,
  onPendingChange,
  notebook,
}: Props & { notebook: NonNullable<ReturnType<typeof parse>> }) {
  const gt = useGT();
  const m = useMessages();
  const target = { environmentId, cwd, relativePath };
  useFileSaveSession(target, onPendingChange);
  const command = useAtomCommand(projectEnvironment.notebook, { reportFailure: false });
  const key = JSON.stringify([environmentId, cwd, relativePath]);
  const [python, setPython] = useLocalStorage("sanucode.kernel." + key, "", Schema.String);
  const read = useAtomQueryRunner(projectEnvironment.readFile, {
    refresh: true,
    reportFailure: false,
  });
  const runAtom = activeRun(key);
  const [active, setActive] = useAtom(runAtom);
  const running = active?.index ?? null;
  const [picker, setPicker] = useState(false);
  const [options, setOptions] = useState<readonly string[]>([]);
  const [path, setPath] = useState("");
  const [error, setError] = useState<string | null>(null);

  const send = async (commandInput: NotebookInput["command"]) => {
    const result = await command({
      environmentId,
      input: { cwd, relativePath, command: commandInput },
    });
    if (result._tag === "Success") return result.value;
    const failure = squashAtomCommandFailure(result);
    if (isNotebookError(failure) && failure.reason === "unavailable") setPython("");
    setError(thrownErrorMessage(failure, m) ?? gt`Could not connect to the kernel.`);
    return null;
  };
  const togglePicker = async (open: boolean) => {
    setPicker(open);
    if (!open) return;
    setPath("");
    const result = await send({ action: "list" });
    if (result?.action === "list") setOptions(result.interpreters);
  };
  const choose = async (value: string) => {
    setPicker(false);
    setError(null);
    if (python && python !== value && !(await send({ action: "restart" }))) return;
    setPython(value);
  };

  const save = (index: number, change: Parameters<typeof updateNotebookCell>[3]) => {
    const latest = getProjectFileContents(environmentId, cwd, relativePath);
    const cell = notebook.cells[index];
    const next = latest && cell ? updateNotebookCell(latest, index, cell, change) : null;
    if (!latest || !next || next === "oversize") {
      setError(
        next
          ? gt`This change exceeds the notebook editing limit.`
          : gt`Notebook changed during execution. Run the cell again.`,
      );
      return false;
    }
    setProjectFileQueryData(environmentId, cwd, relativePath, next, latest);
    changeFileSaveSession(target, next);
    return true;
  };
  const run = (index?: number) => {
    if (appAtomRegistry.get(runAtom)) return false;
    if (!python) {
      void togglePicker(true);
      return false;
    }
    setError(null);
    const stop = new AbortController();
    // Keep Stop and queued saves attached to this file while the user switches tabs.
    const unmount = appAtomRegistry.mount(runAtom);
    const release = acquireFileSaveSession(target, onPendingChange);
    const runCells = async () => {
      for (const [i, cell] of notebook.cells.entries()) {
        if (cell.kind !== "code" || (index !== undefined && i !== index)) continue;
        const snapshot = getProjectFileContents(environmentId, cwd, relativePath);
        if (!snapshot || !matchesNotebookCell(snapshot, i, cell)) {
          setError(gt`Notebook changed during execution. Run the cell again.`);
          break;
        }
        setActive({ index: i, stop });
        const result = await send({ action: "run", python, code: cell.source });
        if (result?.action !== "run") break;
        const file = await read({ environmentId, input: { cwd, relativePath } });
        if (
          file._tag !== "Success" ||
          file.value.truncated ||
          file.value.readOnly ||
          file.value.exists === false
        ) {
          setError(gt`Notebook changed during execution. Run the cell again.`);
          break;
        }
        if (!save(i, result) || stop.signal.aborted || result.failed) break;
      }
    };
    void runCells().finally(() => {
      setActive(null);
      release();
      unmount();
    });
    return true;
  };

  return (
    <>
      <div className="flex flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1">
        <Popover open={picker} onOpenChange={togglePicker}>
          <PopoverTrigger
            render={
              <Button
                variant="ghost"
                size="sm"
                disabled={running !== null}
                title={python || undefined}
              />
            }
          >
            <CpuIcon />
            <span className="max-w-40 truncate">{python ? label(python) : gt`Select kernel`}</span>
            <ChevronDownIcon />
          </PopoverTrigger>
          <PopoverPopup width="md" align="start">
            <div className="grid gap-2 px-3">
              <div className="text-sm font-medium">{gt`Select kernel`}</div>
              {options.map((option) => (
                <Button
                  key={option}
                  variant="ghost"
                  size="sm"
                  title={option}
                  onClick={() => void choose(option)}
                >
                  <span className="min-w-0 truncate">
                    {option.startsWith(cwd)
                      ? option.slice(cwd.length).replace(/^[\\/]/, "")
                      : option}
                  </span>
                </Button>
              ))}
              <form
                className="flex gap-2"
                onSubmit={(event) => {
                  event.preventDefault();
                  if (path.trim()) void choose(path.trim());
                }}
              >
                <Input
                  aria-label={gt`Python executable`}
                  placeholder={gt`Path to Python executable`}
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                />
                <Button type="submit" size="sm" disabled={!path.trim()}>{gt`Use`}</Button>
              </form>
              <p className="text-xs text-muted-foreground">{gt`Choose a Python environment with ipykernel installed. Changing kernels clears variables.`}</p>
            </div>
          </PopoverPopup>
        </Popover>
        <div className="ml-auto flex items-center gap-1">
          {running === null ? (
            <Button variant="ghost" size="sm" onClick={() => void run()}>
              <PlayIcon />
              {gt`Run all`}
            </Button>
          ) : (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                active?.stop.abort();
                void send({ action: "interrupt" });
              }}
            >
              <SquareIcon />
              {gt`Stop`}
            </Button>
          )}
          <FileSurfaceAction
            label={gt`Restart kernel`}
            disabled={!python}
            onPress={() => {
              setError(null);
              active?.stop.abort();
              void send({ action: "restart" });
            }}
          >
            <RotateCcwIcon />
          </FileSurfaceAction>
        </div>
      </div>
      {error ? <FileSurfaceNotice>{error}</FileSurfaceNotice> : null}
      <NotebookPreview
        notebook={notebook}
        editor={{
          running,
          run,
          change: (index, source) => {
            save(index, source);
          },
        }}
      />
    </>
  );
}
