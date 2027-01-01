export const CHAT_WORKSPACE_ICON = "sidebar.left";

export type ChatWorkspaceParams = {
  readonly environmentId: string;
  readonly workspaceId: string;
};

export const chatWorkspaceKey = (environmentId: string, workspaceId: string) =>
  `${environmentId}:${workspaceId}`;

/** The workspace whose page, or one of its files, the routes show last. */
export function selectedChatWorkspaceKey(
  routes: ReadonlyArray<{ readonly name: string; readonly params?: object | undefined }>,
): string | null {
  const params = routes.findLast(
    (route) => route.name === "ChatWorkspace" || route.name === "ChatWorkspaceFile",
  )?.params as ChatWorkspaceParams | undefined;
  return params ? chatWorkspaceKey(params.environmentId, params.workspaceId) : null;
}
