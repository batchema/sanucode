import { projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { resolveFilesystemReadAccess } from "@t3tools/client-runtime/state/filesystem";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useMessages } from "gt-react-native";

import { useEnvironmentConnection } from "../../state/presentation";
import { useEnvironmentQuery } from "../../state/query";
import { environmentSession } from "../../state/session";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { preloadWorkspaceFileContents } from "./preload-workspace-file";
import { useFileTreeEntries } from "./useFileTreeEntries";
import { useProjectEntryActions } from "./useProjectEntryActions";

export function useFilesystemReadAccess(environmentId: EnvironmentId | null) {
  const messages = useMessages();
  const session = useEnvironmentQuery(
    environmentId !== null ? environmentSession.sessionStateAtom(environmentId) : null,
  );
  const environment = useEnvironmentConnection(environmentId);
  return resolveFilesystemReadAccess(
    {
      isCatalogReady: environment.isReady,
      connection: environment.connection,
      session: session.data,
      sessionError: session.error,
    },
    messages,
  );
}

/** The files of a project folder or worktree, as the props of the `FileTreeBrowser` showing them. */
export function useFilesBrowser(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly projectName: string;
  readonly searchQuery: string;
  /** False while another pane lists the same files. */
  readonly listed: boolean;
  readonly onSelectFile: (path: string) => void;
}) {
  const { environmentId, cwd, onSelectFile } = input;
  const { themeAppearance } = useAppearancePreferences();
  const access = useFilesystemReadAccess(environmentId);
  const entries = useFileTreeEntries({
    environmentId,
    cwd: access.canReadFiles && input.listed ? cwd : null,
    searchQuery: input.searchQuery,
  });
  const selectFile = (path: string) => {
    entries.selectPath(path);
    onSelectFile(path);
  };
  const entryActions = useProjectEntryActions({
    environmentId,
    cwd,
    projectName: input.projectName,
    onChange: (change) => {
      entries.followChange(change);
      if (change._tag === "createFile") selectFile(change.relativePath);
    },
  });
  return {
    access,
    entryActions,
    treeProps: {
      revealSelection: entries.revealSelection,
      expandedPaths: entries.expandedPaths,
      setExpandedPaths: entries.setExpandedPaths,
      entries: entries.entries,
      loadingDirectories: entries.loadingDirectories,
      onLoadDirectory: entries.loadDirectory,
      error: entries.error,
      isPending: entries.isPending,
      isRefreshing: entries.isRefreshing,
      searchQuery: input.searchQuery,
      searchResultPaths: entries.searchResultPaths,
      searchTruncated: entries.searchTruncated,
      selectedPath: entries.selectedPath,
      onPreviewFile: (relativePath: string) => {
        if (environmentId === null || cwd === null) return;
        preloadWorkspaceFileContents({
          cwd,
          environmentId,
          relativePath: projectPanelPath(relativePath),
          theme: themeAppearance,
        });
      },
      onRefresh: entries.refresh,
      onSelectFile: selectFile,
      entryActions,
    },
  };
}
