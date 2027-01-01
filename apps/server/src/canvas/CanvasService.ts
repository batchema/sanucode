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
  isCanvasError,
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
  readonly fileIds: ReadonlyArray<string>;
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
      input: CanvasSubscribeInput & {
        /** Names a new canvas, and renames one that exists. */
        readonly title?: CanvasSaveInput["title"] | undefined;
        readonly create: boolean;
      },
      change: (
        elements: ReadonlyArray<CanvasElement>,
      ) => Effect.Effect<ReadonlyArray<CanvasElement>, CanvasError>,
    ) => Effect.Effect<CanvasSummary, CanvasError>;
    readonly read: (
      input: CanvasDeleteInput & {
        /** Whether to load the images too, which can be hundreds of megabytes. */
        readonly files: boolean;
      },
    ) => Effect.Effect<CanvasContent, CanvasError>;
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
const encodeIds = Schema.encodeEffect(Schema.fromJsonString(Schema.Array(Schema.String)));
const encodeFile = Schema.encodeEffect(Schema.fromJsonString(CanvasFile));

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

/** Says what a commit touched, so only the streams that show it read the database. */
interface CanvasChange {
  readonly threadId: ThreadId;
  readonly canvasId: CanvasId;
  /** Whose elements changed. Null when something other than elements did. */
  readonly writer: string | null;
  /** Whether the thread's list of canvases changed. */
  readonly listed: boolean;
}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const changes = yield* PubSub.unbounded<CanvasChange>();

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
  yield* sql`
    CREATE INDEX IF NOT EXISTS sanu_canvas_elements_by_revision
    ON sanu_canvas_elements (canvas_id, revision)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS sanu_canvas_files_by_revision
    ON sanu_canvas_files (canvas_id, revision)
  `;
  yield* sql`
    CREATE INDEX IF NOT EXISTS sanu_canvas_elements_deleted
    ON sanu_canvas_elements (canvas_id, saved_at_ms) WHERE is_deleted = 1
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

  const requireSaved = Effect.fnUntraced(function* (
    input: CanvasDeleteInput,
    row: CanvasRow | undefined,
  ) {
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
  const findSaved = (input: CanvasDeleteInput) =>
    find(input).pipe(Effect.flatMap((row) => requireSaved(input, row)));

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

  const onChange = <A, E>(
    initial: Effect.Effect<A, E>,
    next: Effect.Effect<A, E>,
    concerns: (change: CanvasChange) => boolean,
  ) =>
    Stream.unwrap(
      Effect.gen(function* () {
        // Subscribe before reading so a change between the two is not lost.
        const subscription = yield* PubSub.subscribe(changes);
        return Stream.concat(
          Stream.fromEffect(initial),
          Stream.fromSubscription(subscription).pipe(
            // A slow subscriber reads once for everything that piled up meanwhile.
            Stream.chunks,
            Stream.filter((batch) => batch.some(concerns)),
            Stream.mapEffect(() => next),
          ),
        );
      }),
    );

  const subscribeList: CanvasService["Service"]["subscribeList"] = (threadId) =>
    onChange(
      list(threadId),
      list(threadId),
      (change) => change.listed && change.threadId === threadId,
    ).pipe(Stream.changesWith(sameList));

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
          sql
            .withTransaction(event(snapshot))
            .pipe(NodeSqliteClient.readOnly, storage("Could not read this canvas."));
        return onChange(
          read(true),
          read(false),
          (change) => change.canvasId === input.canvasId && change.writer !== input.writer,
        ).pipe(Stream.filter((value) => value !== null));
      }),
    );

  const write = Effect.fnUntraced(function* (
    row: CanvasRow,
    writer: string,
    elements: ReadonlyArray<CanvasElement>,
    files: ReadonlyArray<CanvasFile>,
  ) {
    if (elements.length + files.length === 0) return;
    const tooLarge = new CanvasError({
      reason: "limit",
      message: `A canvas holds at most ${MAX_ELEMENTS} elements and ${MAX_FILES} images.`,
    });
    if (elements.length > MAX_ELEMENTS) return yield* tooLarge;
    const revision = row.revision + 1;
    const now = DateTime.toEpochMillis(yield* DateTime.now);
    const ids = yield* encodeIds(elements.map(({ id }) => id));
    const [known] = yield* sql<{ count: number }>`
      SELECT COUNT(*) AS "count" FROM sanu_canvas_elements
      WHERE canvas_id = ${row.id} AND element_id IN (SELECT value FROM json_each(${ids}))
    `;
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
    yield* sql`UPDATE sanu_canvases SET revision = ${revision} WHERE canvas_id = ${row.id}`;
    yield* sql`
      DELETE FROM sanu_canvas_elements
      WHERE canvas_id = ${row.id} AND is_deleted = 1 AND saved_at_ms < ${now - TOMBSTONE_TTL_MS}
    `;
    // Most saves only change shapes that are already there, which cannot pass a limit.
    if ((known?.count ?? 0) < elements.length) {
      const [count] = yield* sql<{ count: number }>`
        SELECT COUNT(*) AS "count" FROM sanu_canvas_elements WHERE canvas_id = ${row.id}
      `;
      if ((count?.count ?? 0) > MAX_ELEMENTS) return yield* tooLarge;
    }
    if (files.length > 0) {
      const [count] = yield* sql<{ count: number }>`
        SELECT COUNT(*) AS "count" FROM sanu_canvas_files WHERE canvas_id = ${row.id}
      `;
      if ((count?.count ?? 0) > MAX_FILES) return yield* tooLarge;
    }
  });

  const findOrCreate = Effect.fnUntraced(function* (
    input: CanvasDeleteInput & { readonly title: string },
    createdBy: CanvasSummary["createdBy"],
  ) {
    const existing = yield* find(input);
    if (existing !== undefined) {
      return { row: yield* requireSaved(input, existing), created: false };
    }
    const [count] = yield* sql<{ count: number }>`
      SELECT COUNT(*) AS "count" FROM sanu_canvases
      WHERE thread_id = ${input.threadId} AND deleted_at IS NULL
    `;
    if ((count?.count ?? 0) >= MAX_CANVASES_PER_THREAD) {
      return yield* new CanvasError({
        reason: "limit",
        message: `This thread already has ${MAX_CANVASES_PER_THREAD} canvases. Delete one first.`,
      });
    }
    const row: CanvasRow = {
      id: input.canvasId,
      threadId: input.threadId,
      title: input.title,
      createdBy,
      createdAt: DateTime.formatIso(yield* DateTime.now),
      revision: 0,
      deletedAt: null,
    };
    yield* sql`
      INSERT INTO sanu_canvases (canvas_id, thread_id, title, created_by, revision, created_at)
      VALUES (${row.id}, ${row.threadId}, ${row.title}, ${createdBy}, ${row.revision},
        ${row.createdAt})
    `;
    return { row, created: true };
  });

  // Uninterruptible so a cancelled request cannot commit without telling subscribers.
  const commit = <A, E>(
    input: CanvasDeleteInput,
    effect: Effect.Effect<Pick<CanvasChange, "writer" | "listed"> & { readonly value: A }, E>,
  ) =>
    sql.withTransaction(effect).pipe(
      Effect.tap(({ writer, listed }) =>
        PubSub.publish(changes, {
          threadId: input.threadId,
          canvasId: input.canvasId,
          writer,
          listed,
        }),
      ),
      Effect.map(({ value }) => value),
      Effect.uninterruptible,
    );
  const setTitle = (row: CanvasRow, title: string) =>
    sql`UPDATE sanu_canvases SET title = ${title} WHERE canvas_id = ${row.id}`.pipe(
      Effect.as(toSummary({ ...row, title })),
    );

  const save: CanvasService["Service"]["save"] = Effect.fn("CanvasService.save")(function* (input) {
    yield* commit(
      input,
      Effect.gen(function* () {
        const { row, created } = yield* findOrCreate(input, "user");
        yield* write(row, input.writer, input.elements, input.files);
        return { value: undefined, writer: input.writer, listed: created };
      }),
    ).pipe(storage("Could not save this canvas."));
  });

  const update: CanvasService["Service"]["update"] = Effect.fn("CanvasService.update")(
    function* (input, change) {
      const { title } = input;
      return yield* commit(
        input,
        Effect.gen(function* () {
          const { row, created } = input.create
            ? yield* findOrCreate({ ...input, title: title ?? "Canvas" }, "agent")
            : { row: yield* findSaved(input), created: false };
          const changed = yield* change(yield* readElements(row.id));
          yield* write(row, input.writer, changed, []);
          const renamed = title !== undefined && title !== row.title;
          return {
            value: renamed ? yield* setTitle(row, title) : toSummary(row),
            writer: input.writer,
            listed: created || renamed,
          };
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
          const ids = yield* sql<{ id: string }>`
            SELECT file_id AS "id" FROM sanu_canvas_files WHERE canvas_id = ${row.id}
          `;
          const files = input.files
            ? yield* sql`
                SELECT file_json AS "json" FROM sanu_canvas_files WHERE canvas_id = ${row.id}
              `.pipe(Effect.flatMap(decodeFiles))
            : [];
          return {
            canvas: toSummary(row),
            elements,
            fileIds: ids.map(({ id }) => id),
            files: files.map(({ json }) => json),
          };
        }),
      )
      .pipe(NodeSqliteClient.readOnly, storage("Could not read this canvas."));
  });

  const rename: CanvasService["Service"]["rename"] = Effect.fn("CanvasService.rename")(
    function* (input) {
      return yield* commit(
        input,
        Effect.gen(function* () {
          const value = yield* setTitle(yield* findSaved(input), input.title);
          return { value, writer: null, listed: true };
        }),
      ).pipe(storage("Could not rename this canvas."));
    },
  );

  const remove: CanvasService["Service"]["delete"] = Effect.fn("CanvasService.delete")(
    function* (input) {
      const deletedAt = DateTime.formatIso(yield* DateTime.now);
      yield* commit(
        input,
        Effect.gen(function* () {
          const row = yield* findSaved(input);
          yield* deleteContent(row.id);
          // The row stays so an editor that is still open cannot save the canvas back.
          yield* sql`UPDATE sanu_canvases SET deleted_at = ${deletedAt} WHERE canvas_id = ${row.id}`;
          return { value: undefined, writer: null, listed: true };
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
