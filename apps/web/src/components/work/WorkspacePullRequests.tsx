import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { PullRequestListEntry } from "@t3tools/contracts/pullRequest";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { pullRequestEnvironment } from "../../state/pullRequests";
import { useEnvironmentQuery } from "../../state/query";
import { textDirection } from "../../textDirection";
import { PullRequestRowGlyph } from "../pullRequest/PullRequestListRow";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

export function WorkspacePullRequests({
  environmentId,
  projectId,
  open,
}: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  open: (entry: PullRequestListEntry) => void;
}) {
  const gt = useGT();
  const [query, setQuery] = useState("");
  const list = useEnvironmentQuery(
    pullRequestEnvironment.list({ environmentId, input: { state: "open", projectId, limit: 100 } }),
  );
  const entries = list.data?.entries.filter((entry) =>
    ("#" + entry.number + " " + entry.title + " " + entry.headBranch)
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center gap-2 border-b border-border p-2">
        <Input
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
          aria-label={gt`Search pull requests`}
          placeholder={gt`Search pull requests`}
        />
        {list.isPending && <Spinner />}
      </div>
      <div className="min-h-0 overflow-auto">
        {list.error ? (
          <div className="p-4 text-sm text-destructive">{list.error}</div>
        ) : entries?.length === 0 ? (
          <div className="p-4 text-sm text-muted-foreground">
            <T>No pull requests found</T>
          </div>
        ) : (
          entries?.map((entry) => (
            <button
              key={entry.url}
              type="button"
              className="flex w-full items-center gap-3 border-b border-border p-3 text-start hover:bg-muted"
              onClick={() => open(entry)}
            >
              <PullRequestRowGlyph
                state={entry.state}
                isDraft={entry.isDraft}
                mergeability={entry.mergeability}
              />
              <div className="min-w-0 flex-1">
                <div dir={textDirection(entry.title)} className="truncate text-sm">
                  {entry.title}
                </div>
                <div className="truncate text-xs text-muted-foreground">
                  #{entry.number} · <bdi dir="ltr">{entry.headBranch}</bdi>
                </div>
              </div>
            </button>
          ))
        )}
      </div>
    </div>
  );
}
