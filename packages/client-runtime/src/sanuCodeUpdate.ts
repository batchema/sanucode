import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { isSanuCodeVersion } from "@t3tools/shared/cliRelease";
import { compareSemverVersions } from "@t3tools/shared/semver";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

const Head = Schema.NonEmptyArray(
  Schema.Struct({
    sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
    commit: Schema.Struct({ committer: Schema.Struct({ date: Schema.DateTimeUtcFromString }) }),
  }),
);
const Manifest = Schema.Struct({
  version: Schema.String.check(Schema.isPattern(/^\d+\.\d+\.\d+$/)),
});

const get = (url: string) =>
  HttpClient.get(url).pipe(Effect.flatMap(HttpClientResponse.filterStatusOk));

// The server and Mac independently check this version against their own clone
// of main before executing build scripts. Never build a ref supplied by a peer.
export const findSanuCodeUpdate = Effect.fn("SanuCodeUpdate.find")(
  function* (current: string) {
    const [head] = yield* get(
      "https://api.github.com/repos/batchema/sanucode/commits?sha=main&per_page=1",
    ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Head)));
    const { version } = yield* get(
      `https://raw.githubusercontent.com/batchema/sanucode/${head.sha}/apps/server/package.json`,
    ).pipe(Effect.flatMap(HttpClientResponse.schemaBodyJson(Manifest)));
    const seconds = Math.floor(head.commit.committer.date.epochMilliseconds / 1000);
    const target = `${version}-sanu.${seconds}.g${head.sha.slice(0, 12)}`;
    return !isSanuCodeVersion(current) || compareSemverVersions(target, current) > 0
      ? target
      : null;
  },
  Effect.provide(FetchHttpClient.layer),
  Effect.timeout("20 seconds"),
);

// One desktop install restarts every server it hosts. They share a single choice,
// including when the app has no local server and therefore no environment ID.
export type UpdateSelection = ReadonlySet<EnvironmentId | null>;

type Machine = { readonly environmentId: EnvironmentId };

export function selectUpdateTargets<Server extends Machine, ProviderMachine extends Machine>(
  plan: {
    readonly localVersion: string | null;
    readonly localMachines: readonly Machine[];
    readonly servers: readonly Server[];
    readonly providerMachines: readonly ProviderMachine[];
  },
  selection: UpdateSelection | null,
) {
  if (selection === null) return plan;
  const localIds = new Set(plan.localMachines.map((machine) => machine.environmentId));
  return {
    localVersion: selection.has(null) ? plan.localVersion : null,
    servers: plan.servers.filter((server) => selection.has(server.environmentId)),
    providerMachines: plan.providerMachines.filter(({ environmentId }) =>
      selection.has(
        plan.localVersion !== null && localIds.has(environmentId) ? null : environmentId,
      ),
    ),
  };
}
