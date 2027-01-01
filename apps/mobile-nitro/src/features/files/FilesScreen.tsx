import { projectEntryPath, projectPanelPath } from "@t3tools/client-runtime/project-entry-path";
import { msg } from "gt-i18n";
import { AuthFilesystemWriteScope } from "@t3tools/contracts/auth";
import type {
  ProjectEntry,
  ProjectEntryChange,
  ProjectListEntriesResult,
} from "@t3tools/contracts/project";
import { executeAtomQuery } from "@t3tools/client-runtime/state/runtime";
import { fileBasename } from "@t3tools/shared/path";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Platform } from "nitro-ui-core";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import {
  ListDataSource,
  List,
  type ListItem,
  type ListRenderers,
  Text,
  View,
} from "nitro-ui-renderer";

import type { DetailRoutes, FolderRef } from "../../routes.ts";
import { useMessages } from "../../i18n/messages.ts";
import { useInspectorPane } from "../../navigation/splitView.ts";
import { useFilesystemReadAccess } from "../../state/filesystem.ts";
import { formatQueryError } from "../../state/forge.ts";
import { useOptionalAtomValue } from "../../state/optionalAtom.ts";
import { projectEnvironment } from "../../state/projects.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { useEnvironmentScope } from "../../state/server.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { ContextMenu, type MenuEntry } from "../../ui/ContextMenu.tsx";
import { fileIconName, Icon } from "../../ui/Icon.tsx";
import { type MenuItem, NavigationBar } from "../../ui/NavigationBar.tsx";
import { Pressable } from "../../ui/Pressable.tsx";
import { useListBottomPadding } from "../../ui/bottomInsets.ts";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import {
  ancestorDirectories,
  buildFileTree,
  flattenFileTree,
  removedDirectoryBranches,
  type FileTreeNode,
} from "./fileTree.logic.ts";
import {
  createProjectEntry,
  deleteProjectEntry,
  renameProjectEntry,
  type ProjectEntryTarget,
} from "./projectEntryActions.ts";
import { useThreadWorkspace } from "./threadWorkspace.ts";

type EntryAction = "new-file" | "new-folder" | "rename" | "delete";

const SEARCH_LIMIT = 200;

/** A row above the tree. Its `element` keeps its identity while it draws the same. */
export type LeadRow = { readonly key: string; readonly element: ReactNode };

type Rows = {
  lead: { readonly element: ReactNode };
  entry: {
    readonly node: FileTreeNode;
    readonly depth: number;
    readonly expanded: boolean;
    readonly loading: boolean;
    readonly selected: boolean;
    readonly canChangeEntries: boolean;
  };
  note: { readonly text: string };
  message: { readonly icon: string; readonly title: string; readonly detail: string };
};

interface FileTreeHandlers {
  readonly onToggleDirectory: (path: string, expand: boolean) => void;
  readonly onOpenFile: (path: string) => void;
  readonly onEntryAction: (action: EntryAction, path: string, kind: FileTreeNode["kind"]) => void;
}

const FileTreeHandlersContext = createContext<FileTreeHandlers>({
  onToggleDirectory: () => {},
  onOpenFile: () => {},
  onEntryAction: () => {},
});

function EntryRow(props: Rows["entry"]) {
  const theme = useTheme();
  const m = useMessages();
  const handlers = useContext(FileTreeHandlersContext);
  const { node, depth, expanded, loading, selected } = props;
  const directory = node.kind === "directory";
  const entryActions = (): ReadonlyArray<MenuEntry & { readonly id: EntryAction }> => [
    ...(directory
      ? [
          {
            id: "new-file" as const,
            title: m(msg("New file…")),
            systemImage: "plus",
          },
          {
            id: "new-folder" as const,
            title: m(msg("New folder…")),
            systemImage: "folder.badge.plus",
          },
        ]
      : []),
    {
      id: "rename",
      title: m(msg({ context: "menu item, renames a file or folder" })`Rename…`),
      systemImage: "pencil",
    },
    { id: "delete", title: m(msg("Delete…")), systemImage: "trash", destructive: true },
  ];
  const row = (
    <Pressable
      onPress={() => {
        if (directory) {
          handlers.onToggleDirectory(node.path, !expanded);
        } else {
          handlers.onOpenFile(node.path);
        }
      }}
      layout={{
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        minHeight: Platform.OS === "android" ? 48 : 46,
        paddingLeft: 8 + depth * 18,
        paddingRight: 8,
      }}
      style={{
        background: selected ? theme.splitSelection : theme.screenClear,
        cornerRadius: 12,
        cornerCurve: "continuous",
      }}
    >
      {directory ? (
        <Icon
          name={expanded ? "chevron.down" : "chevron.right"}
          size={12}
          color={theme.iconMuted}
        />
      ) : (
        <View layout={{ width: 12 }} />
      )}
      <Icon
        name={directory ? "folder" : fileIconName(node.path)}
        size={17}
        color={theme.iconSubtle}
      />
      <Text
        fontSize={14}
        fontWeight={selected ? "bold" : "medium"}
        color={selected ? theme.foreground : node.ignored ? theme.tertiary : theme.secondary}
        numberOfLines={1}
        iosRenderer="core-text"
        layout={{ flex: 1 }}
      >
        {node.name}
      </Text>
      {directory && expanded && loading ? (
        <ActivityIndicator layout={{ width: 16, height: 16 }} />
      ) : null}
    </Pressable>
  );
  return (
    <View layout={{ paddingHorizontal: 8 }}>
      {props.canChangeEntries ? (
        <ContextMenu
          title={node.name}
          items={entryActions}
          onSelect={(id) => {
            const action = entryActions().find((entry) => entry.id === id);
            if (action) handlers.onEntryAction(action.id, node.path, node.kind);
          }}
        >
          {row}
        </ContextMenu>
      ) : (
        row
      )}
    </View>
  );
}

function Note(props: Rows["note"]) {
  const theme = useTheme();
  return (
    <Text
      fontSize={13}
      color={theme.secondary}
      numberOfLines={0}
      layout={{ paddingLeft: 20, paddingRight: 20, paddingTop: 12, paddingBottom: 12 }}
    >
      {props.text}
    </Text>
  );
}

const renderers: ListRenderers<Rows> = {
  lead: ({ item }) => item.data.element,
  entry: ({ item }) => <EntryRow {...item.data} />,
  note: ({ item }) => <Note {...item.data} />,
  message: ({ item }) => <ListMessage {...item.data} />,
};

/**
 * apps/mobile's thread Files browser: inline expandable workspace tree with leading directory
 * chevrons, folders first, and live workspace-wide search. Reading needs the session's file access.
 */
export function ThreadFilesScreen() {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const { directory, ...folder } = useRoute().params as DetailRoutes["ThreadFiles"];
  return (
    <FilesBrowser
      folder={folder}
      initialDirectory={directory ?? ""}
      onOpenFile={(path) => navigation.push("ThreadFile", { ...folder, path })}
    />
  );
}

/**
 * Thread Files browser rendered inside the native Inspector (3rd Split column on wide screens or
 * bottom sheet on compact/Duo unfolded portrait). Keeps directory expansion state inline.
 */
export function ThreadFilesInspectorPane(props: {
  readonly folder: FolderRef;
  readonly initialDirectory?: string;
  readonly selectedPath?: string | null;
  readonly onSelectFile: (path: string) => void;
  readonly onEntryChange?: (change: ProjectEntryChange) => void;
}) {
  const inspectorPane = useInspectorPane();
  return (
    <FilesBrowser
      folder={props.folder}
      initialDirectory={props.initialDirectory ?? ""}
      selectedPath={props.selectedPath ? projectEntryPath(props.selectedPath) : null}
      {...(props.onEntryChange === undefined ? {} : { onEntryChange: props.onEntryChange })}
      onOpenFile={(path) => {
        if (inspectorPane?.presentedInSheet) {
          inspectorPane.closeAndRun(() => props.onSelectFile(path));
        } else {
          props.onSelectFile(path);
        }
      }}
    />
  );
}

function initialExpandedSet(
  initialDirectory: string,
  selectedPath: string | null | undefined,
): ReadonlySet<string> {
  const expanded = new Set<string>();
  for (const dir of ancestorDirectories(selectedPath)) expanded.add(dir);
  if (initialDirectory !== "") {
    for (const dir of ancestorDirectories(`${initialDirectory}/_`)) expanded.add(dir);
  }
  return expanded;
}

const NO_LEAD: ReadonlyArray<LeadRow> = [];

/** The file tree of a thread's or workspace's folder, with its search. */
export function FilesBrowser(props: {
  readonly folder: FolderRef;
  readonly initialDirectory: string;
  /** What the bar shows in place of the folder's name. */
  readonly title?: { readonly text: string; readonly subtitle: string };
  readonly menu?: { readonly title: string; readonly items: ReadonlyArray<MenuItem> };
  /** Shown above the tree until a search starts. Must keep its identity while it is the same. */
  readonly lead?: ReadonlyArray<LeadRow>;
  readonly selectedPath?: string | null;
  readonly onOpenFile: (path: string) => void;
  /** Runs after this tree creates, renames or deletes an entry. */
  readonly onEntryChange?: (change: ProjectEntryChange) => void;
}) {
  const theme = useTheme();
  const inspectorPane = useInspectorPane();
  const insets = useSafeArea("left", "right");
  const listBottomPadding = useListBottomPadding(16);
  const { environmentId } = props.folder;
  const { cwd, projectName } = useThreadWorkspace(props.folder);
  const m = useMessages();
  const access = useFilesystemReadAccess(environmentId);
  const [query, setQuery] = useState("");
  const search = query.trim().slice(0, 256);
  const readable = access.canReadFiles ? cwd : null;
  const canWrite = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);
  const entryTarget: ProjectEntryTarget | null =
    canWrite && readable !== null ? { environmentId, cwd: readable, projectName } : null;
  const canChangeEntries = entryTarget !== null;
  const workspaceKey = `${environmentId}:${readable ?? ""}`;

  const rootAtom =
    readable === null
      ? null
      : projectEnvironment.listEntries({
          environmentId,
          input: { cwd: readable, directoryPath: "" },
        });
  const rootResult = useOptionalAtomValue(rootAtom);
  const rootListing = rootResult?._tag === "Success" ? rootResult : null;

  const [treeState, setTreeState] = useState(() => ({
    workspaceKey,
    rootTimestamp: rootListing?.timestamp,
    revealedSelectedPath: props.selectedPath ?? null,
    expandedPaths: initialExpandedSet(props.initialDirectory, props.selectedPath),
    directoryEntries: new Map<string, ReadonlyArray<ProjectEntry>>() as ReadonlyMap<
      string,
      ReadonlyArray<ProjectEntry>
    >,
    loadingDirectories: new Set<string>() as ReadonlySet<string>,
  }));

  // A cached listing may predate a selected search result. Only a fresh listing can rule it out.
  function pruneMissingDirectories(
    current: typeof treeState,
    directory: string,
    listing: ProjectListEntriesResult,
  ) {
    const removed = removedDirectoryBranches(
      [...current.directoryEntries.keys(), ...current.expandedPaths, ...current.loadingDirectories],
      directory,
      listing,
    );
    if (removed.size === 0) return current;
    return {
      ...current,
      directoryEntries: new Map(
        [...current.directoryEntries].filter(([path]) => !removed.has(path)),
      ),
      expandedPaths: new Set([...current.expandedPaths].filter((path) => !removed.has(path))),
      loadingDirectories: new Set(
        [...current.loadingDirectories].filter((path) => !removed.has(path)),
      ),
    };
  }

  if (treeState.workspaceKey !== workspaceKey) {
    setTreeState({
      workspaceKey,
      rootTimestamp: rootListing?.timestamp,
      revealedSelectedPath: props.selectedPath ?? null,
      expandedPaths: initialExpandedSet(props.initialDirectory, props.selectedPath),
      directoryEntries: new Map(),
      loadingDirectories: new Set(),
    });
  } else if (rootListing && treeState.rootTimestamp !== rootListing.timestamp) {
    setTreeState({
      ...pruneMissingDirectories(treeState, "", rootListing.value),
      rootTimestamp: rootListing.timestamp,
    });
  } else if (treeState.revealedSelectedPath !== (props.selectedPath ?? null)) {
    const ancestors = ancestorDirectories(props.selectedPath);
    const nextExpanded = new Set(treeState.expandedPaths);
    for (const dir of ancestors) nextExpanded.add(dir);
    setTreeState({
      ...treeState,
      revealedSelectedPath: props.selectedPath ?? null,
      expandedPaths: nextExpanded,
    });
  }
  const { expandedPaths, directoryEntries, loadingDirectories } = treeState;
  const loadedDirsRef = useRef<Set<string>>(new Set());
  const pendingDirsRef = useRef<Map<string, AbortController>>(new Map());
  const activeWorkspaceRef = useRef(workspaceKey);

  // Abort pending listings and clear loaded-dir cache when workspace changes or unmounts.
  useEffect(() => {
    activeWorkspaceRef.current = workspaceKey;
    const loaded = loadedDirsRef.current;
    const pending = pendingDirsRef.current;
    return () => {
      for (const controller of pending.values()) controller.abort();
      pending.clear();
      loaded.clear();
    };
  }, [workspaceKey]);

  const loadDirectory = (directoryPath: string, force = false) => {
    if (readable === null || directoryPath === "") return;
    if (!force && directoryEntries.has(directoryPath)) return;
    if (pendingDirsRef.current.has(directoryPath)) return;

    const controller = new AbortController();
    pendingDirsRef.current.set(directoryPath, controller);
    setTreeState((current) => {
      const loading = new Set(current.loadingDirectories);
      loading.add(directoryPath);
      return { ...current, loadingDirectories: loading };
    });

    const atom = projectEnvironment.listEntries({
      environmentId,
      input: { cwd: readable, directoryPath },
    });
    // A recreated folder can still have a query in flight for its old contents.
    if (force || loadedDirsRef.current.delete(directoryPath)) {
      appAtomRegistry.refresh(atom);
    } else if (appAtomRegistry.getNodes().has(atom.initialValueTarget ?? atom)) {
      // Reading a cold atom starts the request, so only inspect an existing listing.
      const cached = appAtomRegistry.get(atom);
      if (cached._tag === "Failure" && !cached.waiting) appAtomRegistry.refresh(atom);
    }

    void executeAtomQuery(appAtomRegistry, atom, {
      signal: controller.signal,
      reportFailure: false,
      reportDefect: false,
    }).then((res) => {
      if (controller.signal.aborted || activeWorkspaceRef.current !== workspaceKey) return;
      pendingDirsRef.current.delete(directoryPath);
      if (res._tag === "Success") {
        loadedDirsRef.current.add(directoryPath);
      }
      setTreeState((current) => {
        const loading = new Set(current.loadingDirectories);
        if (!loading.delete(directoryPath)) return current;
        if (res._tag !== "Success") {
          const next = { ...current, loadingDirectories: loading };
          if (current.directoryEntries.has(directoryPath)) return next;
          const expandedPaths = new Set(current.expandedPaths);
          expandedPaths.delete(directoryPath);
          return { ...next, expandedPaths };
        }
        const entries = new Map(current.directoryEntries);
        entries.set(directoryPath, res.value.entries);
        const next = { ...current, directoryEntries: entries, loadingDirectories: loading };
        return force ? pruneMissingDirectories(next, directoryPath, res.value) : next;
      });
    });
  };

  // A removed directory can still have a listing in flight.
  useEffect(() => {
    for (const [path, controller] of pendingDirsRef.current) {
      if (!loadingDirectories.has(path)) {
        loadedDirsRef.current.add(path);
        controller.abort();
        pendingDirsRef.current.delete(path);
      }
    }
    for (const dir of expandedPaths) {
      loadDirectory(dir);
    }
  });

  const searchAtom =
    readable === null || search === ""
      ? null
      : projectEnvironment.searchEntries({
          environmentId,
          input: { cwd: readable, query: search, limit: SEARCH_LIMIT },
        });
  const searchResult = useOptionalAtomValue(searchAtom);
  const [rows] = useState(
    () =>
      new ListDataSource<Rows>({
        // Everything EntryRow reads, since each publish rebuilds the nodes.
        isContentEqualByType: {
          lead: (left, right) => left.data.element === right.data.element,
          entry: (left, right) =>
            left.data.node.path === right.data.node.path &&
            left.data.node.name === right.data.node.name &&
            left.data.node.kind === right.data.node.kind &&
            left.data.node.ignored === right.data.node.ignored &&
            left.data.depth === right.data.depth &&
            left.data.expanded === right.data.expanded &&
            left.data.loading === right.data.loading &&
            left.data.selected === right.data.selected &&
            left.data.canChangeEntries === right.data.canChangeEntries,
        },
      }),
  );

  const refresh = () => {
    if (rootAtom !== null) appAtomRegistry.refresh(rootAtom);
    if (searchAtom !== null) appAtomRegistry.refresh(searchAtom);
    for (const dir of expandedPaths) loadDirectory(dir, true);
  };

  /** Reads the tree again after a change, and opens the folders a new entry went into. */
  const followEntryChange = async (pending: Promise<ProjectEntryChange | null>) => {
    const change = await pending;
    if (change === null) return;
    refresh();
    props.onEntryChange?.(change);
    if (change._tag !== "createFile" && change._tag !== "createFolder") return;
    const folders = ancestorDirectories(change.relativePath);
    for (const folder of folders) loadDirectory(folder, true);
    setTreeState((current) => ({
      ...current,
      expandedPaths: new Set([...current.expandedPaths, ...folders]),
    }));
    if (change._tag === "createFile") props.onOpenFile(projectPanelPath(change.relativePath));
  };

  const handlers: FileTreeHandlers = {
    onToggleDirectory: (path, expand) => {
      if (expand) loadDirectory(path);
      setTreeState((current) => {
        const next = new Set(current.expandedPaths);
        if (expand) next.add(path);
        else next.delete(path);
        return { ...current, expandedPaths: next };
      });
    },
    onOpenFile: (path) => props.onOpenFile(projectPanelPath(path)),
    onEntryAction: (action, path, kind) => {
      if (entryTarget === null) return;
      void followEntryChange(
        action === "new-file"
          ? createProjectEntry(entryTarget, "createFile", path)
          : action === "new-folder"
            ? createProjectEntry(entryTarget, "createFolder", path)
            : action === "rename"
              ? renameProjectEntry(entryTarget, path)
              : deleteProjectEntry(entryTarget, path, kind === "directory"),
      );
    },
  };
  const handlersRef = useRef(handlers);
  useLayoutEffect(() => {
    handlersRef.current = handlers;
  });
  const [rowHandlers] = useState<FileTreeHandlers>(() => ({
    onToggleDirectory: (path, expand) => handlersRef.current.onToggleDirectory(path, expand),
    onOpenFile: (path) => handlersRef.current.onOpenFile(path),
    onEntryAction: (action, path, kind) => handlersRef.current.onEntryAction(action, path, kind),
  }));

  const lead = search === "" ? (props.lead ?? NO_LEAD) : NO_LEAD;
  const isWorkspace = props.folder.workspaceId !== undefined;
  // The native List owns its rows outside React.
  useEffect(() => {
    const publish = (items: ReadonlyArray<ListItem<Rows>>) =>
      rows.replaceData([
        ...lead.map(({ key, element }): ListItem<Rows> => ({
          type: "lead",
          key: `lead:${key}`,
          data: { element },
        })),
        ...items,
      ]);
    const message = (icon: string, title: string, detail = ""): ListItem<Rows> => ({
      type: "message",
      key: "message",
      data: { icon, title, detail },
    });
    if (!access.canReadFiles) {
      publish([
        access.isPending
          ? message("ellipsis", m(msg("Checking file access...")))
          : message(
              "lock",
              m(msg("Files unavailable")),
              access.error ?? m(msg("This connection cannot read host files.")),
            ),
      ]);
      return;
    }
    if (cwd === null) {
      if (isWorkspace) {
        publish([message("ellipsis", m(msg("Loading files…")))]);
        return;
      }
      publish([
        message(
          "folder",
          m(msg("Files unavailable")),
          m(msg("This thread does not have an active workspace path.")),
        ),
      ]);
      return;
    }

    const activeResult = search !== "" ? searchResult : rootResult;
    if (activeResult === null || activeResult._tag === "Initial") {
      publish([
        message("ellipsis", search === "" ? m(msg("Loading files…")) : m(msg("Searching files…"))),
      ]);
      return;
    }

    const activeValue = AsyncResult.getOrElse(activeResult, () => null);
    if (activeValue === null) {
      publish([
        message(
          "exclamationmark.triangle",
          m(msg("Couldn't load files")),
          activeResult._tag === "Failure" ? formatQueryError(activeResult.cause) : "",
        ),
      ]);
      return;
    }

    const merged = new Map<string, ProjectEntry>();
    if (search !== "") {
      for (const entry of activeValue.entries) merged.set(entry.path, entry);
    } else {
      for (const entry of activeValue.entries) merged.set(entry.path, entry);
      for (const entries of directoryEntries.values()) {
        for (const entry of entries) merged.set(entry.path, entry);
      }
    }

    const tree = buildFileTree([...merged.values()]);
    const searchResultPaths =
      search !== "" ? new Set(activeValue.entries.map((entry) => entry.path)) : null;
    const visibleNodes = flattenFileTree({
      nodes: tree,
      expanded: expandedPaths,
      searchResultPaths,
    });

    const items: Array<ListItem<Rows>> = visibleNodes.map(({ node, depth }) => ({
      type: "entry",
      key: node.path,
      data: {
        node,
        depth,
        expanded: search !== "" ? node.kind === "directory" : expandedPaths.has(node.path),
        loading: loadingDirectories.has(node.path),
        selected: node.kind === "file" && node.path === props.selectedPath,
        canChangeEntries,
      },
    }));

    if (items.length === 0) {
      items.push(
        search === ""
          ? message("folder", m(msg("This folder is empty")))
          : message("magnifyingglass", m(msg("No matching files"))),
      );
    }
    if (activeValue.truncated) {
      items.push({
        type: "note",
        key: "truncated",
        data: {
          text:
            search === ""
              ? m(msg("This folder has more entries than can be listed."))
              : m(msg("Showing the first matches. Refine the search to narrow them.")),
        },
      });
    }
    publish(items);
  }, [
    access.canReadFiles,
    access.isPending,
    access.error,
    cwd,
    rootResult,
    searchResult,
    search,
    directoryEntries,
    expandedPaths,
    loadingDirectories,
    rows,
    m,
    props.selectedPath,
    canChangeEntries,
    lead,
    isWorkspace,
  ]);

  // A screen opened on a folder is titled with it, and New puts entries in it.
  const headerFolder = inspectorPane === null ? props.initialDirectory : "";
  const title =
    headerFolder !== ""
      ? fileBasename(headerFolder)
      : m(msg({ context: "screen title, workspace files" })`Files`);
  const subtitle = headerFolder !== "" ? `${projectName} · ${headerFolder}` : projectName;

  return (
    <FileTreeHandlersContext.Provider value={rowHandlers}>
      <View
        layout={{ flex: 1 }}
        style={{ background: inspectorPane !== null ? theme.sheet : theme.screen }}
      >
        <NavigationBar
          title={props.title ?? { text: title, subtitle }}
          {...(props.menu === undefined ? {} : { menu: props.menu })}
          search={{ placeholder: m(msg("Search files")), onChange: setQuery, debounceMs: 200 }}
          {...(entryTarget === null
            ? {}
            : {
                menus: [
                  {
                    id: "new",
                    title: m(msg({ context: "menu title, creates a file or folder" })`New`),
                    icon: "plus",
                    items: [
                      {
                        id: "new-file",
                        title: m(msg("New file…")),
                        icon: "plus",
                        onPress: () =>
                          void followEntryChange(
                            createProjectEntry(entryTarget, "createFile", headerFolder),
                          ),
                      },
                      {
                        id: "new-folder",
                        title: m(msg("New folder…")),
                        icon: "folder.badge.plus",
                        onPress: () =>
                          void followEntryChange(
                            createProjectEntry(entryTarget, "createFolder", headerFolder),
                          ),
                      },
                    ],
                  },
                ],
              })}
        />
        <List
          dataSource={rows}
          renderers={renderers}
          estimatedItemSize={Platform.OS === "android" ? 48 : 46}
          contentPadding={{
            left: insets.left,
            right: insets.right,
            top: 8,
            // Android screens draw under the navigation bar; iOS lists inset themselves.
            bottom: listBottomPadding,
          }}
          refreshControl={{ refreshing: false, onRefresh: refresh }}
          layout={{ flex: 1 }}
        />
      </View>
    </FileTreeHandlersContext.Provider>
  );
}
