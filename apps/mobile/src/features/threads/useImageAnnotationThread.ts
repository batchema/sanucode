import { useNavigation } from "@react-navigation/native";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";
import { useState } from "react";

import { useThreadShell } from "../../state/entities";
import { isDraftThreadRoute } from "./thread-route-state";

/** The thread on or under this screen that a marked-up image can join; null when there is none. */
export function useImageAnnotationThread(): ScopedThreadRef | null {
  const navigation = useNavigation();
  const [thread] = useState((): ScopedThreadRef | null => {
    const route = navigation.getState()?.routes.findLast(({ name }) => name === "Thread");
    if (!route || isDraftThreadRoute(route)) return null;
    const params = route.params as { environmentId?: unknown; threadId?: unknown } | undefined;
    return typeof params?.environmentId === "string" && typeof params.threadId === "string"
      ? {
          environmentId: EnvironmentId.make(params.environmentId),
          threadId: ThreadId.make(params.threadId),
        }
      : null;
  });
  const shell = useThreadShell(thread);
  return shell && !isProviderNativeSubagentThread(shell.source) ? thread : null;
}
