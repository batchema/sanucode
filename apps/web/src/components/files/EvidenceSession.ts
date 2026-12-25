import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { revisionedQuery } from "@t3tools/client-runtime/state/revisionedQuery";
import { AssetWorkspaceAssetNotFoundError, type AssetResource } from "@t3tools/contracts/assets";
import { type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { type ScopedThreadRef } from "@t3tools/contracts/environment";
import { resolvePathLinkTarget } from "@t3tools/shared/fileLinks";
import * as Schema from "effect/Schema";
import * as Atom from "effect/reactivity/Atom";
import { useGT } from "gt-react";

import { toastManager } from "~/components/ui/toast";
import {
  readLocalStorageValue,
  useLocalStorage,
  writeLocalStorageValue,
} from "~/hooks/useLocalStorage";
import { randomUUID } from "~/lib/utils";
import { assetEnvironment } from "~/state/assets";

import {
  EvidenceQuotes,
  evidenceStorageKey,
  isSameQuote,
  MAX_QUOTE_LENGTH,
  MAX_QUOTES,
  sourceKey,
  type EvidencePassage,
  type EvidenceQuote,
} from "./EvidenceLedger.logic";

export interface EvidenceTarget {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  readonly threadRef: ScopedThreadRef;
  /** True for a thread that hasn't been sent, whose files are read by checkout. */
  readonly draftThread: boolean;
  /** The draft that owns the ledger, or null to turn the ledger off. */
  readonly draftPath: string | null;
  /** The document open beside the draft. */
  readonly openSource:
    | { readonly kind: "workspace"; readonly path: string }
    | { readonly kind: "device"; readonly file: globalThis.File }
    | null;
  readonly workspaceMutationId: string | null;
}

const NO_QUOTES: EvidenceQuotes = [];
const sameQuotes = Schema.toEquivalence(EvidenceQuotes);
const isNotFound = Schema.is(AssetWorkspaceAssetNotFoundError);

const workspaceRevisions = Atom.family((key: string) => {
  const [environmentId, mutationId, files] = JSON.parse(key) as [
    EnvironmentId,
    string | null,
    [key: string, resource: AssetResource][],
  ];
  return Atom.make((get) => {
    const revisions = new Map<string, string>();
    for (const [source, resource] of files) {
      const result = get(
        revisionedQuery(
          assetEnvironment.createUrl({ environmentId, input: { resource } }),
          mutationId,
        ),
      );
      if (result._tag === "Success" && result.value.fileRevision !== undefined)
        revisions.set(source, result.value.fileRevision);
      else if (result._tag === "Failure" && isNotFound(squashAtomCommandFailure(result)))
        revisions.set(source, "missing");
    }
    return revisions;
  });
});

/** The evidence saved on this device for one draft, and what its sources look like now. */
export function useEvidence(target: EvidenceTarget) {
  const { environmentId, cwd, threadRef, draftPath, openSource } = target;
  const gt = useGT();
  const storageKey = evidenceStorageKey(environmentId, cwd, draftPath ?? "");
  const [stored] = useLocalStorage(storageKey, NO_QUOTES, EvidenceQuotes);
  const quotes = draftPath === null ? NO_QUOTES : stored;

  const paths = new Set(
    quotes.flatMap(({ source }) => (source.kind === "workspace" ? [source.path] : [])),
  );
  if (draftPath !== null && openSource?.kind === "workspace") paths.add(openSource.path);
  // As an attachment, every file type reports its revision, and refreshing this query never
  // reloads the open preview, which reads the inline one.
  const files = [...paths].map((path) => {
    const absolute = resolvePathLinkTarget(path, cwd);
    const resource: AssetResource = target.draftThread
      ? { _tag: "draft-workspace-file", cwd, path: absolute, disposition: "attachment" }
      : {
          _tag: "media-file",
          threadId: threadRef.threadId,
          path: absolute,
          disposition: "attachment",
          hostOnly: true,
        };
    return [sourceKey({ kind: "workspace", path }), resource];
  });
  const workspace = useAtomValue(
    workspaceRevisions(JSON.stringify([environmentId, target.workspaceMutationId, files])),
  );
  const revisions = new Map(workspace);
  if (openSource?.kind === "device") {
    const { name, size, lastModified } = openSource.file;
    revisions.set(sourceKey({ kind: "device", path: name }), `${size}:${lastModified}`);
  }

  /** Reports whether the change reached storage, which can be full or blocked. */
  const update = (change: (current: EvidenceQuotes) => EvidenceQuotes) => {
    const expected = change(readLocalStorageValue(storageKey, NO_QUOTES, EvidenceQuotes));
    writeLocalStorageValue(storageKey, expected, NO_QUOTES, EvidenceQuotes);
    const saved = sameQuotes(
      readLocalStorageValue(storageKey, NO_QUOTES, EvidenceQuotes),
      expected,
    );
    if (!saved)
      toastManager.add({
        type: "error",
        title: gt`Couldn’t save evidence`,
        description: gt`This device’s storage is full or blocked.`,
      });
    return saved;
  };

  const save = (passage: EvidencePassage) => {
    if (draftPath === null || !openSource) return;
    const warn = (title: string) => toastManager.add({ type: "warning", title });
    if (passage.text.length > MAX_QUOTE_LENGTH) {
      warn(gt`Select a shorter passage to save as evidence.`);
      return;
    }
    const kind = openSource.kind;
    const path = kind === "device" ? openSource.file.name : openSource.path;
    const current = revisions.get(sourceKey({ kind, path }));
    const quote = {
      source: { kind, path, revision: current === "missing" ? null : (current ?? null) },
      pages: [...passage.pages],
      text: passage.text,
      claims: [],
    };
    if (quotes.some((existing) => isSameQuote(existing, quote))) {
      toastManager.add({ type: "info", title: gt`Already in evidence` });
      return;
    }
    if (quotes.length >= MAX_QUOTES) {
      warn(gt`Remove a quote before saving another. This draft’s evidence is full.`);
      return;
    }
    if (update((existing) => [{ ...quote, id: randomUUID() }, ...existing]))
      toastManager.add({ type: "success", title: gt`Saved to evidence` });
  };

  const patch = (id: string, change: (quote: EvidenceQuote) => EvidenceQuote) =>
    update((current) => current.map((quote) => (quote.id === id ? change(quote) : quote)));

  const remove = (quote: EvidenceQuote) => {
    const index = quotes.findIndex(({ id }) => id === quote.id);
    if (index < 0 || !update((current) => current.filter(({ id }) => id !== quote.id))) return;
    const toast = toastManager.add({
      title: gt`Quote removed`,
      actionProps: {
        children: gt`Undo`,
        onClick: () => {
          update((current) =>
            current.some(({ id }) => id === quote.id)
              ? current
              : current.toSpliced(index, 0, quote),
          );
          toastManager.close(toast);
        },
      },
    });
  };

  return { enabled: draftPath !== null, quotes, revisions, save, patch, remove };
}

export type Evidence = ReturnType<typeof useEvidence>;
