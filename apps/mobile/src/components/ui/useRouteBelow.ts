import { NavigationContext, NavigationRouteContext } from "@react-navigation/native";
import { use, useSyncExternalStore } from "react";

/** The name of the route right below this screen's, or undefined outside a navigator. */
export function useRouteBelow(): string | undefined {
  const navigation = use(NavigationContext);
  const route = use(NavigationRouteContext);
  return useSyncExternalStore(
    (onChange) => navigation?.addListener("state", onChange) ?? (() => {}),
    () => {
      const routes = navigation?.getState()?.routes;
      const index = routes?.findIndex((candidate) => candidate.key === route?.key) ?? -1;
      return index > 0 ? routes?.[index - 1]?.name : undefined;
    },
  );
}
