import { trimAsciiWhitespace, type EnvironmentId } from "@t3tools/contracts/baseSchemas";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { fileDisplayName } from "@t3tools/shared/path";
import { useGT, useMessages } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, FolderIcon, GitBranchIcon } from "lucide-react";
import { useState } from "react";

import { usePaginatedBranches } from "../../state/queries";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { vcsEnvironment } from "../../state/vcs";
import { BranchPicker, BranchPickerRefItem } from "../BranchPicker";
import {
  sanitizeNewRefName,
  shouldIncludeBranchPickerItem,
  toBranchActionErrorMessage,
} from "../BranchToolbar.logic";
import { Button } from "../ui/button";
import { ComboboxTrigger } from "../ui/combobox";
import { toastManager } from "../ui/toast";

export function WorkspaceBranchMenu(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
  /** A thread here is mid-turn, so a switch changes files under it. */
  readonly busy: boolean;
  readonly placement?: "header" | "footer";
}) {
  const { environmentId, cwd, busy } = props;
  const footer = props.placement === "footer";
  const Chevron = footer ? ChevronUpIcon : ChevronDownIcon;
  const gt = useGT();
  const messages = useMessages();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const status = useEnvironmentQuery(vcsEnvironment.status({ environmentId, input: { cwd } }));
  const current = status.data?.refName ?? null;
  const branches = usePaginatedBranches(
    { environmentId, cwd: open ? cwd : null, query: sanitizeNewRefName(query) },
    messages,
  );
  const switchRef = useAtomCommand(vcsEnvironment.switchRef, { reportFailure: false });
  const branchByName = new Map(branches.refs.map((branch) => [branch.name, branch]));
  const items = [...branchByName.keys()];
  const normalizedQuery = trimAsciiWhitespace(query).toLowerCase();
  const filteredItems = items.filter((itemValue) =>
    shouldIncludeBranchPickerItem({
      itemValue,
      normalizedQuery,
      createBranchItemValue: null,
      checkoutPullRequestItemValue: null,
    }),
  );
  const dirty = status.data?.hasWorkingTreeChanges === true;
  const notice = busy
    ? gt`A thread here is working. Switching now changes files under it.`
    : dirty
      ? gt`This folder has uncommitted changes. Git keeps them if it can, or refuses the switch.`
      : null;
  const handleOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) setQuery("");
  };
  const select = async (name: string) => {
    handleOpenChange(false);
    if (name === current) return;
    const result = await switchRef({ environmentId, input: { cwd, refName: name } });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    toastManager.add({
      type: "error",
      title: gt`Could not switch the workspace's branch`,
      description: toBranchActionErrorMessage(squashAtomCommandFailure(result), messages),
    });
  };
  if (footer && status.data?.isRepo === false) {
    return (
      <span className="flex min-w-0 items-center gap-1.5 ps-2">
        <FolderIcon className="size-3.5 shrink-0" />
        <span className="truncate" dir="auto">
          {fileDisplayName(cwd)}
        </span>
      </span>
    );
  }
  const detached = footer && status.data?.isRepo && !current;
  const label = current ?? (footer ? fileDisplayName(cwd) : gt`Detached`);
  return (
    <BranchPicker
      items={items}
      filteredItems={filteredItems}
      value={current}
      query={query}
      onQueryChange={setQuery}
      open={open}
      onOpenChange={handleOpenChange}
      onSelectItem={(name) => void select(name)}
      hasNextPage={branches.data?.nextCursor != null}
      isFetchingNextPage={branches.isFetchingNextPage}
      onLoadNext={branches.loadNext}
      statusText={branches.error ?? null}
      isLoadingRefs={branches.isLoadingFirstPage}
      notice={notice}
      popupProps={{
        align: "start",
        side: footer ? "top" : "bottom",
        className: "flex w-80 flex-col",
      }}
      renderItem={(name, index) => {
        const branch = branchByName.get(name);
        return branch ? (
          <BranchPickerRefItem
            branch={branch}
            projectCwd={cwd}
            index={index}
            onClick={() => void select(branch.name)}
          />
        ) : null;
      }}
    >
      <ComboboxTrigger
        render={<Button variant="ghost-muted" size={footer ? "xs" : "compact"} />}
        className={
          footer
            ? "min-w-0 max-w-96 shrink"
            : "min-w-0 max-w-48 shrink [-webkit-app-region:no-drag]"
        }
        aria-label={gt`Workspace branch: ${{ branch: label }}`}
        aria-description={detached ? gt`Detached` : undefined}
      >
        <GitBranchIcon className="size-3.5 shrink-0" />
        <span className="truncate font-mono">
          <bdi dir={current ? "ltr" : "auto"}>{label}</bdi>
          {detached && (
            <>
              {" "}
              · <bdi>{gt`Detached`}</bdi>
            </>
          )}
        </span>
        <Chevron className="size-3 shrink-0" />
      </ComboboxTrigger>
    </BranchPicker>
  );
}
