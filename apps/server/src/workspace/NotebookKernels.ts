// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-timers -- The worker uses Node pipes and unref’d process deadlines.
import * as NodeChildProcess from "node:child_process";
import * as NodeReadline from "node:readline";
import {
  isNotebookError,
  NotebookError,
  type NotebookInput,
  NotebookResult,
} from "@t3tools/contracts/project";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";
import { notebookWorker } from "./notebookWorker.ts";

export class NotebookKernels extends Context.Service<
  NotebookKernels,
  {
    readonly command: (input: NotebookInput) => Effect.Effect<NotebookResult, NotebookError>;
  }
>()("t3/workspace/NotebookKernels") {}

const decode = Schema.decodeUnknownSync(Schema.fromJsonString(NotebookResult));

function start(python: string, cwd: string, onExit: () => void) {
  const child = NodeChildProcess.spawn(python, ["-I", "-u", "-c", notebookWorker], {
    cwd,
    windowsHide: true,
    stdio: ["pipe", "pipe", "ignore"],
  });
  let ready = false;
  let pending: ((result: NotebookResult | NotebookError) => void) | undefined;
  const finish = (result: NotebookResult | NotebookError) => {
    pending?.(result);
    pending = undefined;
  };
  let closed = false;
  const close = (reason: NotebookError["reason"] = "stopped") => {
    if (closed) return;
    closed = true;
    clearTimeout(startup);
    onExit();
    finish(new NotebookError({ reason }));
    child.stdin.end();
    if (child.exitCode === null && child.signalCode === null) {
      setTimeout(() => child.kill(), 3000).unref();
    }
  };
  const onFailure = () => close(ready ? "stopped" : "unavailable");
  const startup = setTimeout(onFailure, 45_000);
  child.on("error", onFailure);
  child.stdin.on("error", onFailure);
  child.on("close", onFailure);
  NodeReadline.createInterface({ input: child.stdout }).on("line", (line) => {
    if (line === "ready") {
      clearTimeout(startup);
      ready = true;
      return;
    }
    try {
      finish(decode(line));
    } catch {
      onFailure();
    }
  });
  return {
    python,
    close,
    interrupt: () => {
      if (pending) child.stdin.write("\n");
    },
    run: (code: string) =>
      new Promise<NotebookResult | NotebookError>((resolve) => {
        if (pending) return resolve(new NotebookError({ reason: "busy" }));
        pending = resolve;
        child.stdin.write(JSON.stringify(code) + "\n");
      }),
  };
}

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const paths = yield* WorkspacePaths.WorkspacePaths;
  const workspaces = yield* KnownWorkspaces.KnownWorkspaces;
  const platform = yield* HostProcess.Platform;
  const sessions = new Map<string, ReturnType<typeof start>>();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const session of sessions.values()) session.close();
    }),
  );
  const command: NotebookKernels["Service"]["command"] = Effect.fn("NotebookKernels.command")(
    function* (input) {
      const { command } = input;
      const invalid = new NotebookError({ reason: "invalid-file" });
      yield* workspaces.assertContains(input.cwd).pipe(Effect.mapError(() => invalid));
      const root = yield* fs.realPath(input.cwd).pipe(Effect.mapError(() => invalid));
      const target = yield* paths
        .resolveRelativePathWithinRoot({ workspaceRoot: root, relativePath: input.relativePath })
        .pipe(Effect.mapError(() => invalid));
      const file = yield* fs.realPath(target.absolutePath).pipe(Effect.mapError(() => invalid));
      if (!/\.ipynb$/i.test(file) || !KnownWorkspaces.isWithinRoot(path, file, root))
        return yield* invalid;
      const cwd = path.dirname(file);
      const existing = sessions.get(file);
      if (command.action === "list") {
        const interpreters: string[] = [];
        for (let dir = cwd; ; dir = path.dirname(dir)) {
          const python = path.join(
            dir,
            ".venv",
            platform === "win32" ? "Scripts/python.exe" : "bin/python",
          );
          if (yield* fs.exists(python).pipe(Effect.orElseSucceed(() => false)))
            interpreters.push(python);
          if (dir === root || dir === path.dirname(dir)) break;
        }
        return { action: "list" as const, interpreters };
      }
      if (command.action !== "run") {
        if (command.action === "restart") existing?.close();
        else existing?.interrupt();
        return { action: command.action };
      }
      if (
        !path.isAbsolute(command.python) ||
        !(yield* fs.exists(command.python).pipe(Effect.orElseSucceed(() => false)))
      ) {
        return yield* new NotebookError({ reason: "unavailable" });
      }
      let session = sessions.get(file);
      if (session && session.python !== command.python) {
        session.close();
        session = undefined;
      }
      if (!session) {
        const next: ReturnType<typeof start> = yield* Effect.try({
          try: () =>
            start(command.python, cwd, () => {
              if (sessions.get(file) === next) sessions.delete(file);
            }),
          catch: () => new NotebookError({ reason: "unavailable" }),
        });
        session = next;
        sessions.set(file, session);
      }
      const { run } = session;
      const result = yield* Effect.promise(() => run(command.code));
      if (isNotebookError(result)) return yield* result;
      return result;
    },
  );
  return NotebookKernels.of({ command });
});
export const layer = Layer.effect(NotebookKernels, make);
