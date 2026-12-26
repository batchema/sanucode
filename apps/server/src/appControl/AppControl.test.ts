import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { expect, it } from "@effect/vitest";
import * as Schema from "effect/Schema";
import { AppCommand } from "@t3tools/contracts/appControl";
import { AuthSessionId, ThreadId, MessageId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as AppControl from "./AppControl.ts";

const isAppCommand = Schema.is(AppCommand);
const commandAction = (command: AppCommand) => ({ _tag: "command", command }) as const;
const makeAppControl = AppControl.make.pipe(Effect.provide(NodeCrypto.layer));
const desktop = { sessionId: AuthSessionId.make("desktop"), windowId: "socket-a:0" };
const browser = { sessionId: AuthSessionId.make("browser"), windowId: "socket-b:0" };
// Another tab of the same browser: same session and RPC client id, its own socket.
const browserTab = { ...browser, windowId: "socket-c:0" };

const origin = { threadId: ThreadId.make("t"), messageId: MessageId.make("msg") };
const other = { ...origin, messageId: MessageId.make("second") };
it.effect("routes by original send and accepts replies only on the same socket", () =>
  Effect.gen(function* () {
    const appControl = yield* makeAppControl;
    const desktopRequests = yield* appControl.connect(desktop);
    const browserRequests = yield* appControl.connect(browser);
    yield* appControl.sent(browser, origin);
    yield* appControl.edited(browser, origin);
    yield* appControl.connect(browserTab).pipe(Effect.asVoid);
    const toBrowser = yield* appControl
      .run(commandAction("sidebar.toggle"), origin)
      .pipe(Effect.forkChild);
    const browserRequest = Option.getOrThrow(yield* Stream.runHead(browserRequests));
    yield* appControl.respond(browserTab, {
      requestId: browserRequest.requestId,
      result: "unsupported",
    });
    yield* appControl.respond(browser, {
      requestId: browserRequest.requestId,
      result: "ran",
    });
    expect(yield* Fiber.join(toBrowser)).toBe("ran");
    yield* appControl.sent(desktop, other);
    const run = yield* appControl
      .run(commandAction("terminal.toggle"), other)
      .pipe(Effect.forkChild);
    const request = Option.getOrThrow(yield* Stream.runHead(desktopRequests));
    expect(request.action).toEqual(commandAction("terminal.toggle"));
    // Another session cannot answer for this window.
    yield* appControl.respond(browser, { requestId: request.requestId, result: "ran" });
    yield* appControl.respond(desktop, {
      requestId: request.requestId,
      result: "not-handled",
    });
    expect(yield* Fiber.join(run)).toBe("not-handled");
  }).pipe(Effect.scoped),
);

it.effect(
  "an edit from another tab or a client without settings access revokes the original binding",
  () =>
    Effect.gen(function* () {
      const service = yield* makeAppControl;
      yield* service.connect(browser).pipe(Effect.asVoid);
      yield* service.connect(browserTab).pipe(Effect.asVoid);
      for (const editor of [browserTab, undefined]) {
        yield* service.sent(browser, origin);
        yield* service.edited(editor, origin);
        expect(
          yield* service.run(commandAction("sidebar.toggle"), origin).pipe(Effect.flip),
        ).toBeInstanceOf(AppControl.AppControlNoWindowError);
      }
    }).pipe(Effect.scoped),
);

it.effect("releases pending calls on disconnect and never restores old turns on reconnect", () =>
  Effect.gen(function* () {
    const service = yield* makeAppControl;
    const run = yield* Effect.scoped(
      Effect.gen(function* () {
        const stream = yield* service.connect(browser);
        yield* service.sent(browser, origin);
        const fiber = yield* service
          .run(commandAction("sidebar.toggle"), origin)
          .pipe(Effect.forkChild);
        yield* Stream.runHead(stream);
        return fiber;
      }),
    );
    expect(yield* Fiber.join(run).pipe(Effect.flip)).toBeInstanceOf(
      AppControl.AppControlNoWindowError,
    );
    yield* service.connect(browser).pipe(Effect.asVoid);
    expect(
      yield* service.run(commandAction("sidebar.toggle"), origin).pipe(Effect.flip),
    ).toBeInstanceOf(AppControl.AppControlNoWindowError);
  }).pipe(Effect.scoped),
);

it.effect("fails when no window is open or the window does not answer", () =>
  Effect.gen(function* () {
    const appControl = yield* makeAppControl;
    yield* Effect.scoped(appControl.connect(desktop).pipe(Effect.asVoid));
    expect(
      yield* appControl.run(commandAction("terminal.toggle"), other).pipe(Effect.flip),
    ).toBeInstanceOf(AppControl.AppControlNoWindowError);
    const requests = yield* appControl.connect(desktop);
    yield* appControl.sent(desktop, other);
    const run = yield* appControl
      .run(commandAction("terminal.toggle"), other)
      .pipe(Effect.forkChild);
    yield* Stream.runHead(requests);
    yield* TestClock.adjust("5 seconds");
    expect(yield* Fiber.join(run).pipe(Effect.flip)).toBeInstanceOf(
      AppControl.AppControlTimeoutError,
    );
  }).pipe(Effect.scoped),
);

it("keeps send and selection shortcuts under user control", () => {
  for (const command of [
    "composer.sendAlternate",
    "composer.sendBackground",
    "composer.sendAndNewThread",
    "composer.sendAndNextThread",
    "chat.citeSelection",
  ]) {
    expect(isAppCommand(command)).toBe(false);
  }
});
