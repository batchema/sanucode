import type {
  AppAction,
  AppControlRequest,
  AppControlResponseInput,
  AppControlResult,
} from "@t3tools/contracts/appControl";
import type { AuthSessionId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2StoredEvent,
} from "@t3tools/contracts/orchestrationV2";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";

import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

/** One window's connection to this server. */
export interface AppControlClient {
  readonly sessionId: AuthSessionId;
  /** Unique per socket and RPC client, since tabs share a session. */
  readonly windowId: string;
}

export class AppControlNoWindowError extends Schema.TaggedError<AppControlNoWindowError>()(
  "AppControlNoWindowError",
  {},
) {}

export class AppControlTimeoutError extends Schema.TaggedError<AppControlTimeoutError>()(
  "AppControlTimeoutError",
  {},
) {}

const RESPONSE_TIMEOUT = "5 seconds";

export class AppControl extends Context.Service<
  AppControl,
  {
    /** Registers a window; the commands sent to it arrive until the scope closes. */
    readonly connect: (
      client: AppControlClient,
    ) => Effect.Effect<Stream.Stream<AppControlRequest>, never, Scope.Scope>;
    readonly sent: (client: AppControlClient, origin: Origin) => Effect.Effect<void>;
    readonly edited: (client: AppControlClient | undefined, origin: Origin) => Effect.Effect<void>;
    readonly respond: (
      client: AppControlClient,
      response: AppControlResponseInput,
    ) => Effect.Effect<void>;

    readonly run: (
      action: AppAction,
      origin: Origin,
    ) => Effect.Effect<AppControlResult, AppControlNoWindowError | AppControlTimeoutError>;
  }
>()("t3/appControl/AppControl") {}

interface Origin {
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
}

export function messageOrigin(
  command: OrchestrationV2Command,
  events: readonly OrchestrationV2StoredEvent[],
): Origin | undefined {
  if (command.type === "message.dispatch" && !command.guestMessageId) return command;
  if (command.type !== "runtime-request.respond" && command.type !== "queued-run.edit") return;
  // Answers and queue edits carry the message ID in the committed events.
  for (const { event } of events) {
    if (
      event.type === "message.updated" &&
      event.threadId === command.threadId &&
      event.payload.role === "user" &&
      event.payload.createdBy === "user" &&
      (event.payload.creationSource === "web" || event.payload.creationSource === "mobile")
    )
      return { threadId: command.threadId, messageId: event.payload.id };
  }
}

interface Window {
  readonly queue: Queue.Queue<AppControlRequest>;
  readonly messages: Set<string>;
}

interface Pending {
  readonly window: Window;
  readonly deferred: Deferred.Deferred<AppControlResult, AppControlNoWindowError>;
}

const originKey = ({ threadId, messageId }: Origin) => JSON.stringify([threadId, messageId]);
const windowKey = (client: AppControlClient) => JSON.stringify([client.sessionId, client.windowId]);

export const make = Effect.gen(function* () {
  const random = yield* SecureRandom.SecureRandom;
  const windows = new Map<string, Window>();
  const pending = new Map<string, Pending>();

  const connect: AppControl["Service"]["connect"] = (client) =>
    Effect.acquireRelease(
      Effect.gen(function* () {
        const queue = yield* Queue.dropping<AppControlRequest>(8);
        const window: Window = { queue, messages: new Set() };
        windows.set(windowKey(client), window);
        return window;
      }),
      (window) =>
        Effect.gen(function* () {
          if (windows.get(windowKey(client)) === window) windows.delete(windowKey(client));
          for (const entry of pending.values()) {
            if (entry.window === window)
              yield* Deferred.fail(entry.deferred, new AppControlNoWindowError());
          }
          yield* Queue.shutdown(window.queue);
        }),
    ).pipe(
      Effect.map((window) =>
        Stream.fromQueue(window.queue).pipe(
          Stream.filter((req) => pending.get(req.requestId)?.window === window),
        ),
      ),
    );

  const sent: AppControl["Service"]["sent"] = (client, origin) =>
    Effect.sync(() => {
      const messages = windows.get(windowKey(client))?.messages;
      if (!messages) return;
      // Retain concurrent turns only on the socket that accepted the original send.
      if (messages.size >= 256) {
        const oldest = messages.values().next();
        if (!oldest.done) messages.delete(oldest.value);
      }
      messages.add(originKey(origin));
    });

  const edited: AppControl["Service"]["edited"] = (client, origin) =>
    Effect.sync(() => {
      // An edit can revoke the original window's access, never grant it on another socket.
      const editor = client && windows.get(windowKey(client));
      const key = originKey(origin);
      for (const window of windows.values()) {
        if (window !== editor) window.messages.delete(key);
      }
    });

  const respond: AppControl["Service"]["respond"] = Effect.fn("AppControl.respond")(
    function* (client, response) {
      const entry = pending.get(response.requestId);
      if (!entry || entry.window !== windows.get(windowKey(client))) return;
      yield* Deferred.succeed(entry.deferred, response.result);
    },
  );

  const run: AppControl["Service"]["run"] = Effect.fn("AppControl.run")(function* (action, origin) {
    const requestId = yield* random.uuidV4();
    const deferred = yield* Deferred.make<AppControlResult, AppControlNoWindowError>();
    const key = originKey(origin);
    const target = Array.from(windows.values()).find((w) => w.messages.has(key));
    if (!target) return yield* new AppControlNoWindowError();
    return yield* Effect.acquireUseRelease(
      Effect.sync(() => pending.set(requestId, { window: target, deferred })),
      () =>
        Queue.offer(target.queue, { requestId, action, originBound: true }).pipe(
          Effect.flatMap((accepted) =>
            accepted
              ? Deferred.await(deferred).pipe(Effect.timeoutOption(RESPONSE_TIMEOUT))
              : Effect.succeed(Option.none<AppControlResult>()),
          ),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new AppControlTimeoutError()),
              onSome: Effect.succeed,
            }),
          ),
        ),
      () => Effect.sync(() => pending.delete(requestId)),
    );
  });

  return AppControl.of({ connect, sent, edited, respond, run });
});

export const layer = Layer.effect(AppControl, make);
