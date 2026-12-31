import {
  annotateRender,
  annotationComment,
  attachAnnotation,
  mobileImageAnnotationActions,
} from "@t3tools/client-runtime/html-render-citation";
import { assetMediaReference, mediaUrlReference } from "@t3tools/client-runtime/media-reference";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import {
  type AnnotatedImage,
  htmlRenderAnnotationMessage,
  imageAnnotationPage,
  readAnnotatedImage,
  readHtmlRenderAnnotation,
} from "@t3tools/shared/htmlRender";
import { imageDataUrlMimeType } from "@t3tools/shared/image";
import * as Base64 from "effect/encoding/Base64";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { refreshAssetUrl } from "../../state/assets.ts";
import { attachedImageMaxEdge } from "../../state/composerAttachments.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { decodeDataImageUri } from "../../ui/dataImageUri.ts";
import { NavigationBar } from "../../ui/NavigationBar.tsx";
import { downloadImage } from "../../ui/RemoteImage.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert, prompt } from "../../ui/uikit.ts";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { returnToAnnotationThread } from "../files/openImagePreview.ts";
import { AnnotationToolbar } from "./AnnotationToolbar.tsx";
import { insertImageAnnotation, useComposerQuoteLocked } from "./Composer.tsx";

async function imageDataUrl(params: DetailRoutes["ImageAnnotation"]): Promise<string> {
  const url =
    "url" in params ? params.url : await refreshAssetUrl(params.environmentId, params.resource);
  if (!url) throw new Error("The image has no address.");
  const bytes = new Uint8Array(decodeDataImageUri(url) ?? (await downloadImage(url)));
  return `data:${imageDataUrlMimeType(bytes)};base64,${Base64.encode(bytes)}`;
}

/** apps/mobile's ImageAnnotator: drawing on one image, whose marked-up copy joins the draft. */
export function ImageAnnotationScreen() {
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const params = useRoute().params as DetailRoutes["ImageAnnotation"];
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea("top", "left", "right");
  const bottomInset = useBottomInset();
  const locked = useComposerQuoteLocked(params.thread);
  const post = useRef<PostToPage | null>(null);
  const comment = useRef("");
  const open = useRef<AbortController>(null);
  const [page, setPage] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [tool, setTool] = useState<"draw" | "region">("draw");
  const [targets, setTargets] = useState("");
  const [attaching, setAttaching] = useState(false);

  const show = useEffectEvent((dataUrl: string) =>
    setPage(
      imageAnnotationPage({
        dataUrl,
        background: theme.screen,
        maxBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
        maxEdge: attachedImageMaxEdge(),
      }),
    ),
  );
  const failLoad = useEffectEvent(() => {
    alert(m(msg("Could not load image")), m(msg("Try again.")));
    navigation.goBack();
  });
  // The route's params never change, so a URL re-minted while drawing cannot lose the marks.
  useEffect(() => {
    const controller = new AbortController();
    open.current = controller;
    imageDataUrl(params).then(
      (dataUrl) => {
        if (!controller.signal.aborted) show(dataUrl);
      },
      () => {
        if (!controller.signal.aborted) failLoad();
      },
    );
    return () => controller.abort();
  }, [params]);

  const send = (action: Parameters<typeof htmlRenderAnnotationMessage>[0]) =>
    post.current?.(htmlRenderAnnotationMessage(action));
  const askComment = async () => {
    const value = await prompt({
      title: m(annotationComment),
      initialValue: comment.current,
      confirmText: m(attachAnnotation),
    });
    if (value === undefined) return;
    comment.current = value;
    setAttaching(true);
    send("export");
  };
  const attach = async (image: AnnotatedImage | null) => {
    const signal = open.current?.signal;
    if (!signal || signal.aborted) return;
    const reference =
      "url" in params ? mediaUrlReference(params.url) : assetMediaReference(params.resource);
    const result = image
      ? await insertImageAnnotation(params.thread, {
          source: { name: params.title, reference, origin: params.origin },
          image,
          comment: comment.current,
          signal,
        }).catch(() => ({ error: m(msg("Try again.")) }))
      : { error: m(msg("This image can’t be drawn on.")) };
    if (signal.aborted) return;
    setAttaching(false);
    if (result.error === null) returnToAnnotationThread(navigation);
    else alert(m(msg("Could not attach image")), result.error);
  };

  return (
    <View
      layout={{
        flex: 1,
        paddingTop: insets.top,
        paddingBottom: bottomInset + 8,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
      style={{ background: theme.screen }}
    >
      <NavigationBar title={{ text: m(annotateRender) }} />
      <View layout={{ flex: 1 }}>
        {page === null ? null : (
          <WebView
            source={{ html: page }}
            layout={{ flex: 1 }}
            blocksBackSwipe
            onAttach={(next) => {
              post.current = next;
              return () => {
                if (post.current === next) post.current = null;
              };
            }}
            onLoadEnd={() => {
              setReady(true);
              send(tool);
            }}
            onTerminate={() => navigation.goBack()}
            onMessage={(data) => {
              const message: unknown = JSON.parse(data);
              const image = readAnnotatedImage(message);
              if (image !== undefined) void attach(image);
              else setTargets((current) => readHtmlRenderAnnotation(message) ?? current);
            }}
          />
        )}
        {ready && !attaching ? null : (
          <View
            layout={{
              position: "absolute",
              top: 0,
              left: 0,
              right: 0,
              bottom: 0,
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <ActivityIndicator />
          </View>
        )}
      </View>
      <AnnotationToolbar
        actions={mobileImageAnnotationActions(tool, targets, ready && !attaching && !locked)}
        onAction={(id) => {
          if (id === "attach") void askComment();
          else if (id === "draw" || id === "region") {
            setTool(id);
            send(id);
          } else if (id === "undo") send(id);
        }}
        layout={{ alignSelf: "center", marginTop: 8 }}
      />
    </View>
  );
}
