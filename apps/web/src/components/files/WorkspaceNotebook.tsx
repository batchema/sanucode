import * as Schema from "effect/Schema";
import { useState, type ReactNode } from "react";
import { useGT, useMessages } from "gt-react";
import {
  FlaskConicalIcon,
  ChevronDownIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
  CpuIcon,
} from "lucide-react";
import { type NotebookInput, isNotebookError } from "@t3tools/contracts/project";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { Button } from "~/components/ui/button";
import { Toggle } from "~/components/ui/toggle";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { projectEnvironment } from "~/state/projects";
import { useAtom } from "@effect/atom-react";
import { Editor, type EditorFactory } from "@pierre/diffs/edit";
import { EditProvider } from "@pierre/diffs/react";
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
import { useNotebookStudy } from "./NotebookStudy";
import { matchesNotebookCell, updateNotebookCell } from "./notebookEdit";
import { notebookOutputs, openNotebook } from "./extendedDocumentPreview";

import type { NotebookCell } from "./officePreviewProtocol";
import { fnv1a32 } from "~/lib/diffRendering";
import { notebookCellKeys } from "./NotebookOutline";

const createCellEditor: EditorFactory<unknown, undefined> = (editorType, options, editStateKey) =>
  new Editor(editorType, options, editStateKey);

const PracticeSources = Schema.fromJsonString(Schema.Record(Schema.String, Schema.String));
const decodePracticeSources = Schema.decodeSync(PracticeSources);
function practiceSources(key: string) {
  try {
    return decodePracticeSources(sessionStorage.getItem(key) ?? "{}");
  } catch {
    return {};
  }
}
type PracticeCell = Pick<NotebookCell, "source" | "executionCount" | "outputs"> & {
  edited: boolean;
};

const practiceCells = Atom.family((key: string) =>
  Atom.make<ReadonlyMap<string, PracticeCell>>(
    new Map(
      Object.entries(practiceSources(key)).map(([id, source]) => [
        id,
        { source, outputs: [], edited: true },
      ]),
    ),
  ).pipe(Atom.setIdleTTL(30 * 60_000)),
);

const activeRun = Atom.family((_key: string) =>
  Atom.make<{ index: number; stop: AbortController } | null>(null),
);

type Props = FileSaveTarget & {
  contents: string;
  onQuote: (text: string) => void;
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

  return notebook ? <NotebookEditor {...props} notebook={notebook} /> : props.children;
}

function label(python: string) {
  const parts = python.split(/[\\/]/);
  return (parts.at(-3) === ".venv" ? parts.at(-4) : parts.at(-3)) || python;
}

export function NotebookEditor({
  environmentId,
  cwd,
  relativePath,
  onPendingChange,
  notebook: original,
  onQuote,
}: FileSaveTarget & {
  onPendingChange?: FilePendingListener;
  onQuote: (text: string) => void;
  notebook: NonNullable<ReturnType<typeof parse>>;
}) {
  const gt = useGT();
  const m = useMessages();
  const target = { environmentId, cwd, relativePath };

  const command = useAtomCommand(projectEnvironment.notebook, { reportFailure: false });
  const key = JSON.stringify([environmentId, cwd, relativePath]);
  // A mode switch in a different window must never turn edits here into file writes.
  const modeKey = "sanucode.practice." + key;
  const [practiceEnabled, setPractice] = useState(() => {
    try {
      return sessionStorage.getItem(modeKey) === "true";
    } catch {
      return false;
    }
  });
  const practice = !onPendingChange || practiceEnabled;
  useFileSaveSession(target, practice ? undefined : onPendingChange);
  const storageKey = "sanucode.exercises." + key;
  const practiceAtom = practiceCells(storageKey);
  const [drafts, setDrafts] = useAtom(practiceAtom);
  const keys = notebookCellKeys(original.cells);
  const draftKeys = keys.map(
    (id, i) => id + ":" + original.cells[i]!.kind + ":" + fnv1a32(original.cells[i]!.source),
  );
  const study = useNotebookStudy(key, practice ? original.cells : [], draftKeys);
  const changed = new Set<number>();
  const notebook = practice
    ? {
        ...original,
        cells: original.cells.map((cell, i) => {
          const draft = drafts.get(draftKeys[i]!);
          if (!draft) return cell;
          changed.add(i);
          const { executionCount: _, ...base } = cell;
          return { ...base, ...draft };
        }),
      }
    : original;
  const currentKeys = new Set(draftKeys);
  const unmatched = practice
    ? [...drafts].filter(([id, draft]) => draft.edited && !currentKeys.has(id))
    : [];
  const updatePractice = (index: number, cell: NotebookCell | null) => {
    const id = draftKeys[index]!;
    const next = new Map(appAtomRegistry.get(practiceAtom));
    if (cell) next.set(id, { ...cell, edited: cell.source !== original.cells[index]?.source });
    else next.delete(id);
    setDrafts(next);
    if (cell && cell.source === notebook.cells[index]?.source) return;
    const sources: Record<string, string> = {};
    for (const [key, draft] of next) {
      if (draft.edited) sources[key] = draft.source;
    }
    try {
      if (Object.keys(sources).length) sessionStorage.setItem(storageKey, JSON.stringify(sources));
      else sessionStorage.removeItem(storageKey);
    } catch {
      setError(gt`Storage is full. Copy your practice edits before leaving this notebook.`);
    }
  };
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
  const run = (index?: number, above = false) => {
    if (appAtomRegistry.get(runAtom)) return false;
    if (!python) {
      void togglePicker(true);
      return false;
    }
    setError(null);
    const stop = new AbortController();
    // Keep Stop and queued saves attached to this file while the user switches tabs.
    const unmount = appAtomRegistry.mount(runAtom);
    const release = practice
      ? appAtomRegistry.mount(practiceAtom)
      : acquireFileSaveSession(target, onPendingChange);
    const runCells = async () => {
      for (const [i, cell] of notebook.cells.entries()) {
        if (cell.kind !== "code" || (index !== undefined && (above ? i >= index : i !== index)))
          continue;
        if (practice) {
          setActive({ index: i, stop });
          const result = await send({ action: "run", python, code: cell.source });
          if (result?.action !== "run") break;
          const { executionCount: _, ...base } = cell;
          updatePractice(i, {
            ...base,
            ...(result.execution_count === null ? {} : { executionCount: result.execution_count }),
            outputs: notebookOutputs(result.outputs),
          });
          if (stop.signal.aborted || result.failed) break;
          continue;
        }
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
    void runCells()
      .catch((cause: unknown) =>
        setError(thrownErrorMessage(cause, m) ?? gt`Could not display cell output.`),
      )
      .finally(() => {
        setActive(null);
        release();
        unmount();
      });
    return true;
  };

  const toolbar = (
    <>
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
                  {option.startsWith(cwd) ? option.slice(cwd.length).replace(/^[\\/]/, "") : option}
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
      {onPendingChange ? (
        <Toggle
          size="sm"
          variant="ghost"
          pressed={practice}
          disabled={running !== null}
          onPressedChange={(enabled) => {
            setPractice(enabled);
            try {
              if (enabled) sessionStorage.setItem(modeKey, "true");
              else sessionStorage.removeItem(modeKey);
            } catch {
              setError(gt`Storage is full. Copy your practice edits before leaving this notebook.`);
            }
          }}
        >
          <FlaskConicalIcon />
          {gt`Practice`}
        </Toggle>
      ) : null}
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
    </>
  );
  return (
    <EditProvider createEditor={createCellEditor}>
      <NotebookPreview
        key={(practice ? "practice" : "edit") + key}
        notebook={notebook}
        editor={{
          keys,
          study: practice ? study : undefined,
          quote: (index, includeOutput) => {
            const cell = notebook.cells[index]!;
            const output = (includeOutput ? cell.outputs : [])
              .filter((o) => o.kind === "text")
              .map((o) => o.text)
              .join("\n");
            const excerpt = (text: string) =>
              text.length > 12000 ? text.slice(0, 6000) + "\n[…]\n" + text.slice(-6000) : text;
            const body = [excerpt(cell.source), output ? "Output:\n" + excerpt(output) : ""]
              .filter(Boolean)
              .join("\n\n");
            onQuote(
              relativePath +
                " · Cell " +
                (index + 1) +
                (practice ? " (practice)" : "") +
                "\n" +
                body.replace(/^/gm, "> "),
            );
          },
          toolbar,
          notice: (
            <>
              {practice ? (
                <div className="border-b border-border/60 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
                  <span className="font-medium text-foreground">{gt`Practice`}</span> ·{" "}
                  {gt`Edits stay in this tab. Code runs in the live kernel and can change variables and files.`}
                </div>
              ) : null}
              {unmatched.length ? (
                <details className="max-h-48 overflow-y-auto border-b border-border/60 px-3 py-2 text-xs">
                  <summary className="cursor-pointer font-medium">{gt`The notebook changed. Recover earlier practice edits`}</summary>
                  {unmatched.map(([id, draft]) => (
                    <pre
                      className="mt-2 rounded bg-muted/40 p-2 whitespace-pre-wrap break-words select-text"
                      key={id}
                    >
                      {draft.source}
                    </pre>
                  ))}
                </details>
              ) : null}
              {error ? <FileSurfaceNotice>{error}</FileSurfaceNotice> : null}
            </>
          ),
          changed,
          reset: practice ? (i) => updatePractice(i, null) : undefined,
          running,
          run,
          change: (index, source) => {
            if (practice) {
              const cell = notebook.cells[index];
              if (!cell || running !== null) return;
              const { executionCount: _, ...base } = cell;
              updatePractice(index, { ...base, source, outputs: [] });
            } else save(index, source);
          },
        }}
      />
    </EditProvider>
  );
}
