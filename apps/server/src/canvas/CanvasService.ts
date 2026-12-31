import { CanvasId, ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  CanvasElement,
  CanvasError,
  type CanvasEvent,
  CanvasFile,
  type CanvasDeleteInput,
  type CanvasListResult,
  type CanvasRenameInput,
  type CanvasSaveInput,
  type CanvasSubscribeInput,
  type CanvasSummary,
} from "@t3tools/contracts/canvas";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

/** Enough for any real drawing; they stop a looping agent from filling the database. */
const MAX_CANVASES_PER_THREAD = 100;
const MAX_ELEMENTS = 10_000;
const MAX_FILES = 100;
/** An editor offline for longer than this can bring a deleted shape back, as in Excalidraw. */
const TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;

interface CanvasContent {
  readonly canvas: CanvasSummary;
  readonly elements: ReadonlyArray<CanvasElement>;
  readonly files: ReadonlyArray<CanvasFile>;
}

export class CanvasService extends Context.Service<
  CanvasService,
  {
    readonly list: (threadId: ThreadId) => Effect.Effect<CanvasListResult, CanvasError>;
    readonly subscribeList: (threadId: ThreadId) => Stream.Stream<CanvasListResult, CanvasError>;
    readonly subscribe: (input: CanvasSubscribeInput) => Stream.Stream<CanvasEvent, CanvasError>;
    /** Merges the changes in, creating the canvas on its first save. */
    readonly save: (input: CanvasSaveInput) => Effect.Effect<void, CanvasError>;
    /** Reads and changes the elements in one transaction, so an edit in between is not lost. */
    readonly update: (
      input: Omit<CanvasSaveInput, "elements" | "files">,
      change: (
        elements: ReadonlyArray<CanvasElement>,
      ) => Effect.Effect<ReadonlyArray<CanvasElement>, CanvasError>,
    ) => Effect.Effect<CanvasSummary, CanvasError>;
    readonly read: (input: CanvasDeleteInput) => Effect.Effect<CanvasContent, CanvasError>;
    readonly rename: (input: CanvasRenameInput) => Effect.Effect<CanvasSummary, CanvasError>;
    readonly delete: (input: CanvasDeleteInput) => Effect.Effect<void, CanvasError>;
  }
>()("t3/canvas/CanvasService") {}

const CanvasRow = Schema.Struct({
  id: CanvasId,
  threadId: ThreadId,
  title: Schema.String,
  createdBy: Schema.Literals(["user", "agent"]),
  createdAt: Schema.String,
  revision: Schema.Int,
  deletedAt: Schema.NullOr(Schema.String),
});
type CanvasRow = typeof CanvasRow.Type;

const decodeCanvases = Schema.decodeUnknownEffect(Schema.Array(CanvasRow));
const decodeElements = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ json: Schema.fromJsonString(CanvasElement) })),
);
const decodeFiles = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ json: Schema.fromJsonString(CanvasFile) })),
);
const encodeElement = Schema.encodeEffect(Schema.fromJsonString(CanvasElement));
const encodeFile = Schema.encodeEffect(Schema.fromJsonString(CanvasFile));

const isCanvasError = Schema.is(CanvasError);
const toSummary = ({ id, threadId, title, createdBy, createdAt }: CanvasRow): CanvasSummary => ({
  id,
  threadId,
  title,
  createdBy,
  createdAt,
});
const sameList = (left: CanvasListResult, right: CanvasListResult) =>
  left.canvases.length === right.canvases.length &&
  left.canvases.every(
    ({ id, title }, index) =>
      id === right.canvases[index]?.id && title === right.canvases[index]?.title,
  );

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  // Slow subscribers need only the newest signal: each reads whatever changed since it last read.
  const changes = yield* PubSub.sliding<void>(1);
  const notifyChanged = PubSub.publish(changes, undefined).pipe(Effect.asVoid);

  // Not a numbered migration: this fork's number would hide the upstream migration that takes it.
  yield* sql`
    CREATE TABLE IF NOT EXISTS sanu_canvases (
      canvas_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      title TEXT NOT NULL,
      created_by TEXT NOT NULL,
      revision INTEGER NOT NULL,
      created_at TEXT NOT NULL,
      deleted_at TEXT
    )
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS sanu_canvases_by_thread ON sanu_canvases (thread_id, created_at)
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS sanu_canvas_elements (
      canvas_id TEXT NOT NULL,
      element_id TEXT NOT NULL,
      version INTEGER NOT NULL,
      version_nonce INTEGER NOT NULL,
      is_deleted INTEGER NOT NULL,
      revision INTEGER NOT NULL,
      writer TEXT NOT NULL,
      saved_at_ms INTEGER NOT NULL,
      element_json TEXT NOT NULL,
      PRIMARY KEY (canvas_id, element_id)
    )
  `;
  yield* sql`
    CREATE TABLE IF NOT EXISTS sanu_canvas_files (
      canvas_id TEXT NOT NULL,
      file_id TEXT NOT NULL,
      revision INTEGER NOT NULL,
      writer TEXT NOT NULL,
      file_json TEXT NOT NULL,
      PRIMARY KEY (canvas_id, file_id)
    )
  `;
  const deleteContent = (canvasId: CanvasId) =>
    Effect.all([
      sql`DELETE FROM sanu_canvas_elements WHERE canvas_id = ${canvasId}`,
      sql`DELETE FROM sanu_canvas_files WHERE canvas_id = ${canvasId}`,
    ]);
  const ofDeletedThreads = yield* sql<{ id: CanvasId }>`
    SELECT canvas_id AS "id" FROM sanu_canvases
    WHERE thread_id IN (
      SELECT thread_id FROM orchestration_v2_projection_threads WHERE deleted_at IS NOT NULL
    )
  `;
  yield* Effect.forEach(
    ofDeletedThreads,
    ({ id }) =>
      deleteContent(id).pipe(
        Effect.andThen(sql`DELETE FROM sanu_canvases WHERE canvas_id = ${id}`),
        sql.withTransaction,
      ),
    { discard: true },
  );

  const storage =
    (message: string) =>
    <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      Effect.mapError(effect, (cause) =>
        isCanvasError(cause) ? cause : new CanvasError({ reason: "storage", message, cause }),
      );

  const columns = sql`canvas_id AS "id", thread_id AS "threadId", title, revision,
    created_by AS "createdBy", created_at AS "createdAt", deleted_at AS "deletedAt"`;

  const find = Effect.fnUntraced(function* (input: CanvasDeleteInput) {
    const [row] = yield* sql`
      SELECT ${columns} FROM sanu_canvases
      WHERE canvas_id = ${input.canvasId} AND thread_id = ${input.threadId}
    `.pipe(Effect.flatMap(decodeCanvases));
    return row;
  });

  const findSaved = Effect.fnUntraced(function* (input: CanvasDeleteInput) {
    const row = yield* find(input);
    if (row === undefined) {
      return yield* new CanvasError({
        reason: "not-found",
        message: `This thread has no canvas with id ${input.canvasId}.`,
      });
    }
    if (row.deletedAt !== null) {
      return yield* new CanvasError({ reason: "deleted", message: "This canvas was deleted." });
    }
    return row;
  });

  const readElements = (canvasId: CanvasId) =>
    sql`
      SELECT element_json AS "json" FROM sanu_canvas_elements WHERE canvas_id = ${canvasId}
    `.pipe(
      Effect.flatMap(decodeElements),
      Effect.map((rows) => rows.map(({ json }) => json)),
    );

  const list = Effect.fn("CanvasService.list")(function* (threadId: ThreadId) {
    const rows = yield* sql`
      SELECT ${columns} FROM sanu_canvases
      WHERE thread_id = ${threadId} AND deleted_at IS NULL
      ORDER BY created_at, canvas_id
    `.pipe(
      NodeSqliteClient.readOnly,
      Effect.flatMap(decodeCanvases),
      storage("Could not read this thread's canvases."),
    );
    return { canvases: rows.map(toSummary) };
  });

  const onChange = <A, E>(initial: Effect.Effect<A, E>, next: Effect.Effect<A, E>) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(initial),
          Stream.fromSubscription(subscription).pipe(Stream.mapEffect(() => next)),
        );
      }),
    );

  const subscribeList: CanvasService["Service"]["subscribeList"] = (threadId) =>
    onChange(list(threadId), list(threadId)).pipe(Stream.changesWith(sameList));

  const subscribe: CanvasService["Service"]["subscribe"] = (input) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const seen = yield* Ref.make<{ revision: number; state: CanvasEvent["state"] }>({
          revision: 0,
          state: "new",
        });
        const event = Effect.fn("CanvasService.subscribe")(function* (snapshot: boolean) {
          const last = yield* Ref.get(seen);
          const row = yield* find(input);
          const state: CanvasEvent["state"] =
            row === undefined ? "new" : row.deletedAt === null ? "saved" : "deleted";
          const revision = row?.revision ?? 0;
          if (!snapshot && revision === last.revision && state === last.state) return null;
          const since = sql`canvas_id = ${input.canvasId} AND revision > ${last.revision}
            ${snapshot ? sql`` : sql`AND writer <> ${input.writer}`}`;
          const elements = yield* sql`
            SELECT element_json AS "json" FROM sanu_canvas_elements WHERE ${since}
          `.pipe(Effect.flatMap(decodeElements));
          const files = yield* sql`
            SELECT file_json AS "json" FROM sanu_canvas_files WHERE ${since}
          `.pipe(Effect.flatMap(decodeFiles));
          yield* Ref.set(seen, { revision, state });
          if (!snapshot && state === last.state && elements.length + files.length === 0) {
            return null;
          }
          return {
            snapshot,
            state,
            elements: elements.map(({ json }) => json),
            files: files.map(({ json }) => json),
          } satisfies CanvasEvent;
        });
        const read = (snapshot: boolean) =>
          // One transaction, so a save between the reads cannot be skipped by its revision.
          sql.withTransaction(event(snapshot)).pipe(storage("Could not read this canvas."));
        return onChange(read(true), read(false)).pipe(Stream.filter((value) => value !== null));
      }),
    );

  const write = Effect.fnUntraced(function* (
    row: CanvasRow,
    writer: string,
    elements: ReadonlyArray<CanvasElement>,
    files: ReadonlyArray<CanvasFile>,
  ) {
    if (elements.length + files.length === 0) return;
    const revision = row.revision + 1;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    for (const element of elements) {
      const json = yield* encodeElement(element);
      yield* sql`
        INSERT INTO sanu_canvas_elements (canvas_id, element_id, version, version_nonce, is_deleted,
          revision, writer, saved_at_ms, element_json)
        VALUES (${row.id}, ${element.id}, ${element.version}, ${element.versionNonce},
          ${element.isDeleted ? 1 : 0}, ${revision}, ${writer}, ${now}, ${json})
        ON CONFLICT (canvas_id, element_id) DO UPDATE SET
          version = excluded.version, version_nonce = excluded.version_nonce,
          is_deleted = excluded.is_deleted, revision = excluded.revision, writer = excluded.writer,
          saved_at_ms = excluded.saved_at_ms, element_json = excluded.element_json
        WHERE excluded.version > version
          OR (excluded.version = version AND excluded.version_nonce < version_nonce)
      `;
    }
    for (const file of files) {
      const json = yield* encodeFile(file);
      yield* sql`
        INSERT INTO sanu_canvas_files (canvas_id, file_id, revision, writer, file_json)
        VALUES (${row.id}, ${file.id}, ${revision}, ${writer}, ${json})
        ON CONFLICT (canvas_id, file_id) DO NOTHING
      `;
    }
    yield* sql`
      DELETE FROM sanu_canvas_elements
      WHERE canvas_id = ${row.id} AND is_deleted = 1 AND saved_at_ms < ${now - TOMBSTONE_TTL_MS}
    `;
    yield* sql`UPDATE sanu_canvases SET revision = ${revision} WHERE canvas_id = ${row.id}`;
    const [count] = yield* sql<{ elements: number; files: number }>`
      SELECT
        (SELECT COUNT(*) FROM sanu_canvas_elements WHERE canvas_id = ${row.id}) AS "elements",
        (SELECT COUNT(*) FROM sanu_canvas_files WHERE canvas_id = ${row.id}) AS "files"
    `;
    if ((count?.elements ?? 0) > MAX_ELEMENTS || (count?.files ?? 0) > MAX_FILES) {
      return yield* new CanvasError({
        reason: "limit",
        message: `A canvas holds at most ${MAX_ELEMENTS} elements and ${MAX_FILES} images.`,
      });
    }
  });

  const findOrCreate = Effect.fnUntraced(function* (
    input: Omit<CanvasSaveInput, "elements" | "files">,
    createdBy: CanvasSummary["createdBy"],
  ) {
    if ((yield* find(input)) !== undefined) return yield* findSaved(input);
    const { canvases } = yield* list(input.threadId);
    if (canvases.length >= MAX_CANVASES_PER_THREAD) {
      return yield* new CanvasError({
        reason: "limit",
        message: `This thread already has ${MAX_CANVASES_PER_THREAD} canvases. Delete one first.`,
      });
    }
    const createdAt = DateTime.formatIso(yield* DateTime.now);
    yield* sql`
      INSERT INTO sanu_canvases (canvas_id, thread_id, title, created_by, revision, created_at)
      VALUES (${input.canvasId}, ${input.threadId}, ${input.title}, ${createdBy}, 0, ${createdAt})
    `;
    return yield* findSaved(input);
  });

  // Uninterruptible so a cancelled request cannot commit without telling subscribers.
  const commit = <A, E>(effect: Effect.Effect<A, E>) =>
    sql.withTransaction(effect).pipe(
      Effect.tap(() => notifyChanged),
      Effect.uninterruptible,
    );

  const save: CanvasService["Service"]["save"] = Effect.fn("CanvasService.save")(function* (input) {
    yield* commit(
      findOrCreate(input, "user").pipe(
        Effect.flatMap((row) => write(row, input.writer, input.elements, input.files)),
      ),
    ).pipe(storage("Could not save this canvas."));
  });

  const update: CanvasService["Service"]["update"] = Effect.fn("CanvasService.update")(
    function* (input, change) {
      return yield* commit(
        Effect.gen(function* () {
          const row = yield* findOrCreate(input, "agent");
          const changed = yield* change(yield* readElements(row.id));
          yield* write(row, input.writer, changed, []);
          return toSummary(row);
        }),
      ).pipe(storage("Could not save this canvas."));
    },
  );

  const read: CanvasService["Service"]["read"] = Effect.fn("CanvasService.read")(function* (input) {
    return yield* sql
      .withTransaction(
        Effect.gen(function* () {
          const row = yield* findSaved(input);
          const elements = yield* readElements(row.id);
          const files = yield* sql`
            SELECT file_json AS "json" FROM sanu_canvas_files WHERE canvas_id = ${row.id}
          `.pipe(Effect.flatMap(decodeFiles));
          return { canvas: toSummary(row), elements, files: files.map(({ json }) => json) };
        }),
      )
      .pipe(storage("Could not read this canvas."));
  });

  const rename: CanvasService["Service"]["rename"] = Effect.fn("CanvasService.rename")(
    function* (input) {
      return yield* commit(
        Effect.gen(function* () {
          const row = yield* findSaved(input);
          yield* sql`UPDATE sanu_canvases SET title = ${input.title} WHERE canvas_id = ${row.id}`;
          return toSummary({ ...row, title: input.title });
        }),
      ).pipe(storage("Could not rename this canvas."));
    },
  );

  const remove: CanvasService["Service"]["delete"] = Effect.fn("CanvasService.delete")(
    function* (input) {
      const deletedAt = DateTime.formatIso(yield* DateTime.now);
      yield* commit(
        Effect.gen(function* () {
          const row = yield* findSaved(input);
          yield* deleteContent(row.id);
          // The row stays so an editor that is still open cannot save the canvas back.
          yield* sql`UPDATE sanu_canvases SET deleted_at = ${deletedAt} WHERE canvas_id = ${row.id}`;
        }),
      ).pipe(storage("Could not delete this canvas."));
    },
  );

  return CanvasService.of({
    list,
    subscribeList,
    subscribe,
    save,
    update,
    read,
    rename,
    delete: remove,
  });
});

export const layer = Layer.effect(CanvasService, make);
