import type { AppAction } from "@t3tools/contracts/appControl";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Effect from "effect/Effect";
import * as AppControl from "../appControl/AppControl.ts";
import { type Caller, readCaller, unavailable } from "./threadAccess.ts";

export type ClientCheck = Effect.Effect<
  Caller,
  OrchestratorMcpFailure,
  Effect.Services<ReturnType<typeof readCaller>>
>;
const invalid = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

export const userOrigin = Effect.fn("ClientControl.userOrigin")(function* (check: ClientCheck) {
  const { caller, threads, scope } = yield* check;
  if (
    !caller?.activeRunId ||
    scope.thread?.subagent ||
    caller.lineage.relationshipToParent === "subagent" ||
    caller.workflowRun ||
    caller.delegatedFrom
  )
    return yield* invalid("Client control requires a user-started turn.");
  const { turnItems } = yield* threads
    .getProjectThreadRecords({ projectId: caller.projectId, threadId: caller.id }, ["turnItems"], {
      turnItemRunIds: [caller.activeRunId],
      turnItemTypes: ["user_message", "notification"],
    })
    .pipe(Effect.mapError(unavailable));
  // Steers and notifications can continue the same run. Never fall back to an earlier user input.
  const latest = turnItems.at(-1);
  if (
    latest?.type !== "user_message" ||
    latest.createdBy !== "user" ||
    (latest.creationSource !== "web" && latest.creationSource !== "mobile") ||
    latest.status !== "completed" ||
    latest.context?.guest ||
    latest.workflowScript ||
    latest.senderThreadId ||
    latest.linkedSender ||
    latest.scheduledTaskId ||
    latest.idleCompaction
  )
    return yield* invalid("Client control requires a delivered user message.");
  if ((yield* check).caller?.activeRunId !== caller.activeRunId)
    return yield* invalid("The calling turn ended.");
  return { threadId: caller.id, messageId: latest.messageId };
});

/** Runs an action in the user's window, failing with `refusals` when the window declines it. */
export const runInWindow = Effect.fn("EnvironmentTools.runInWindow")(function* (
  check: ClientCheck,
  action: AppAction,
  refusals: Record<"other-environment" | "not-handled", string>,
) {
  const failed = (message: string) =>
    Effect.fail(new OrchestratorMcpFailure({ code: "orchestration_error", message }));
  const origin = yield* userOrigin(check);
  const appControl = yield* AppControl.AppControl;
  const result = yield* appControl.run(action, origin).pipe(
    Effect.catchTags({
      AppControlNoWindowError: () =>
        failed(
          "No eligible sending client. Check Settings → Tools → Client control. After reconnecting, send a new message.",
        ),
      AppControlTimeoutError: () =>
        failed(
          "The user's window didn't answer. It may still act when it wakes, so check before retrying.",
        ),
    }),
  );
  if (typeof result !== "string") return result;
  if (result === "disabled")
    return yield* invalid("Enable Settings → Tools → Client control on this device.");
  if (result === "save-failed")
    return yield* invalid("The client could not save these preferences.");
  if (result === "unsupported")
    return yield* invalid("This client does not support the requested action.");
  if (result === "conflict") return yield* invalid("Preferences changed. Read them again.");
  if (result !== "ran") return yield* invalid(refusals[result]);
  return { ran: true };
});
