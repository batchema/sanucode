import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcess from "effect/process/ChildProcess";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

class MacSigningIdentityQueryError extends Schema.TaggedError<MacSigningIdentityQueryError>()(
  "MacSigningIdentityQueryError",
  { exitCode: Schema.Number },
) {}

export function parseMacSigningIdentities(output: string) {
  const identities = new Map<string, string>();
  for (const [, hash, name] of output.matchAll(
    /^\s*\d+\)\s+([A-F0-9]{40}) "(Apple Development: .+)"/gimu,
  )) {
    if (hash && name) identities.set(hash.toUpperCase(), name);
  }
  return Array.from(identities, ([fingerprint, name]) => ({ fingerprint, name }));
}

export type MacSigningIdentity = ReturnType<typeof parseMacSigningIdentities>[number];

export const listMacSigningIdentities = Effect.fn("listMacSigningIdentities")(
  function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const handle = yield* spawner.spawn(
      ChildProcess.make("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning"], {
        stdin: "ignore",
        stderr: "ignore",
      }),
    );
    const [stdout, exitCode] = yield* Effect.all(
      [handle.stdout.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
      { concurrency: 2 },
    );
    if (exitCode !== 0) return yield* new MacSigningIdentityQueryError({ exitCode });
    return parseMacSigningIdentities(stdout);
  },
  Effect.scoped,
  Effect.timeout("10 seconds"),
);
