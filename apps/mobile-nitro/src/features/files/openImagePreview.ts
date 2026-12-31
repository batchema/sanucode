import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { isProviderNativeSubagentThread } from "@t3tools/contracts/orchestrationV2";
import { Platform } from "nitro-ui-core";
import type { StackNavigationProp } from "nitro-ui-navigation";
import type { View } from "nitro-ui-renderer/hybrids";

import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentThreadShells } from "../../state/threads.ts";
import { watchAssetUrlState } from "../../state/assets.ts";
import { presentImageViewer, updateImageViewer } from "../../ui/uikit.ts";
import type { ImageGalleryItem } from "./FilePreviews.tsx";

type ImagePreviewParams = DetailRoutes["ImagePreview"];

let presentation = 0;

export function previewedImages(params: ImagePreviewParams): ReadonlyArray<ImageGalleryItem> {
  if ("items" in params) return params.items;
  return [
    "url" in params
      ? { title: params.title, url: params.url }
      : { title: params.title, resource: params.resource },
  ];
}

function nearestThreadParams(navigation: StackNavigationProp<DetailRoutes>) {
  const route = navigation.getState().routes.findLast(({ name }) => name === "Thread");
  return route?.params as DetailRoutes["Thread"] | undefined;
}

/** Back to the chat a marked-up image joined, where its chip shows. */
export function returnToAnnotationThread(navigation: StackNavigationProp<DetailRoutes>): void {
  const params = nearestThreadParams(navigation);
  if (params) navigation.popTo("Thread", params);
  else navigation.goBack();
}

/** The thread on or under this screen that a marked-up image can join; null when there is none. */
export function annotationThread(
  navigation: StackNavigationProp<DetailRoutes>,
): ScopedThreadRef | null {
  const params = nearestThreadParams(navigation);
  if (params === undefined) return null;
  const { environmentId, threadId } = params;
  const thread = { environmentId, threadId };
  const shell = appAtomRegistry.get(environmentThreadShells.threadShellAtom(thread));
  return shell !== null && !isProviderNativeSubagentThread(shell.source) ? thread : null;
}

export function annotateImage(
  navigation: StackNavigationProp<DetailRoutes>,
  thread: ScopedThreadRef,
  { environmentId, origin }: Pick<ImagePreviewParams, "environmentId" | "origin">,
  item: ImageGalleryItem,
): void {
  navigation.push("ImageAnnotation", { ...item, thread, environmentId, origin });
}

/**
 * Opens images full screen. iOS presents apps/mobile's native gallery, which grows out of
 * `sources[i]` (the thumbnail each page was tapped from, when known); Android pushes ImagePreview.
 */
export function openImagePreview(
  navigation: StackNavigationProp<DetailRoutes>,
  params: ImagePreviewParams,
  sources: ReadonlyArray<View | null | undefined> = [],
): void {
  if (Platform.OS !== "ios") {
    navigation.push("ImagePreview", params);
    return;
  }
  const items = previewedImages(params);
  const thread = annotationThread(navigation);
  if (items.length === 0) return;
  const selectedIndex = "items" in params ? (params.initialIndex ?? 0) : 0;
  const token = ++presentation;
  const stops: Array<() => void> = [];
  presentImageViewer(
    items.map((item, index) => {
      const source = sources[index] ?? undefined;
      return {
        url: "url" in item ? item.url : "",
        title: item.title,
        ...(source === undefined ? {} : { source }),
      };
    }),
    Math.max(0, Math.min(items.length - 1, selectedIndex)),
    (annotatedPage) => {
      for (const stop of stops) stop();
      if (presentation === token) presentation++;
      const item = annotatedPage === undefined ? undefined : items[annotatedPage];
      if (item && thread) annotateImage(navigation, thread, params, item);
    },
    thread !== null,
  );
  // Subscribed after presenting, so no update reaches the viewer this one replaces. Watching the
  // shared URL, not refreshing it, keeps the tapped thumbnails drawn; the native page takes the
  // first URL, and a newly minted one after its download fails.
  items.forEach((item, index) => {
    if (!("resource" in item)) return;
    stops.push(
      watchAssetUrlState(params.environmentId, item.resource, (state) => {
        if (presentation !== token || state._tag === "Loading") return;
        // A cached URL can outlive its signature; the refresh after mount brings a live one.
        if (state._tag === "Success" && state.expiresAt <= Date.now()) return;
        updateImageViewer(index, state._tag === "Success" ? state.url : "");
      }),
    );
  });
}
