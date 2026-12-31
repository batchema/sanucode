import {
  annotateRender,
  annotationComment,
  attachAnnotation,
  mobileImageAnnotationActions,
} from "@t3tools/client-runtime/html-render-citation";
import type { AnnotatedImageSource } from "@t3tools/client-runtime/preview-annotation-context";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { PROVIDER_SEND_TURN_MAX_IMAGE_BYTES } from "@t3tools/contracts/chatAttachment";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import {
  htmlRenderAnnotationMessage,
  imageAnnotationPage,
  readAnnotatedImage,
  readHtmlRenderAnnotation,
  type AnnotatedImage,
} from "@t3tools/shared/htmlRender";
import { imageDataUrlMimeType } from "@t3tools/shared/image";
import { msg, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { Modal, View } from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import * as Dialog from "../../components/ui/Dialog";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { downloadAttachmentForPreview } from "../../lib/attachmentDownload";
import { attachImageAnnotation } from "../../state/imageAnnotations";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import { scopedThreadKey } from "../../lib/scopedEntities";
import { AnnotationToolbar } from "./AnnotationToolbar";
import { useReturnToThread } from "./thread-inspector-navigation";
import { useHtmlRenderTheme } from "./useHtmlRenderTheme";

async function imageDataUrl(uri: string, name: string, signal: AbortSignal) {
  const { File } = await import("expo-file-system");
  const local = /^(file|content):/i.test(uri)
    ? { uri, dispose: () => {} }
    : await downloadAttachmentForPreview({
        url: uri,
        attachment: { name, mimeType: "image/*" },
        signal,
        allowInlineImage: true,
      });
  if (!local) return null;
  const base64 = await new File(local.uri).base64().finally(local.dispose);
  const head = Uint8Array.from(atob(base64.slice(0, 680)), (byte) => byte.charCodeAt(0));
  return `data:${imageDataUrlMimeType(head)};base64,${base64}`;
}

/** Full-screen drawing on one image. Attach adds the marked-up copy to the thread's draft. */
export function ImageAnnotator(props: {
  readonly uri: string;
  readonly source: AnnotatedImageSource;
  readonly thread: ScopedThreadRef;
  readonly onClose: () => void;
}) {
  const { source, thread } = props;
  // A URL re-minted while drawing must not reload the page and lose the marks.
  const [image] = useState({ uri: props.uri, name: source.name });
  const m = useMessages();
  const theme = useHtmlRenderTheme();
  const returnToThread = useReturnToThread();
  const { pendingSendOwnerKey } = useGlobalVoiceInput();
  const webView = useRef<WebView<object>>(null);
  const comment = useRef("");
  const open = useRef<AbortController>(null);
  const [page, setPage] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [tool, setTool] = useState<"draw" | "region">("draw");
  const [targets, setTargets] = useState("");
  const [attaching, setAttaching] = useState(false);
  const locked =
    attaching || pendingSendOwnerKey === scopedThreadKey(thread.environmentId, thread.threadId);

  const failLoad = useEffectEvent((error: unknown) => {
    Dialog.alert(
      m(msg("Could not load image")),
      errorDisplayMessage(error, m) ?? m(msg("Try again.")),
    );
    props.onClose();
  });
  const show = useEffectEvent((dataUrl: string) =>
    setPage(
      imageAnnotationPage({
        dataUrl,
        background: theme.variables["--background"] ?? "transparent",
        maxBytes: PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
      }),
    ),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- downloads the image once for the page and cancels it on close
  useEffect(() => {
    const controller = new AbortController();
    open.current = controller;
    imageDataUrl(image.uri, image.name, controller.signal).then(
      (dataUrl) => {
        if (!controller.signal.aborted && dataUrl) show(dataUrl);
      },
      (error: unknown) => {
        if (!controller.signal.aborted) failLoad(error);
      },
    );
    return () => controller.abort();
  }, [image]);

  const post = (action: Parameters<typeof htmlRenderAnnotationMessage>[0]) =>
    webView.current?.injectJavaScript(
      `window.postMessage(${JSON.stringify(htmlRenderAnnotationMessage(action))}, "*"); true;`,
    );
  const askComment = () =>
    void Dialog.prompt({
      title: m(annotationComment),
      initialValue: comment.current,
      confirmText: m(attachAnnotation),
      onConfirm: (value) => {
        comment.current = value;
        setAttaching(true);
        post("export");
      },
    });
  const attach = async (image: AnnotatedImage | null) => {
    const signal = open.current?.signal;
    if (!signal || signal.aborted) return;
    const result = image
      ? await attachImageAnnotation(thread, {
          source,
          image,
          comment: comment.current,
          signal,
        }).catch((error: unknown) => ({
          error: errorDisplayMessage(error, m) ?? m(msg("Try again.")),
        }))
      : { error: m(msg("This image can’t be drawn on.")) };
    if (signal.aborted) return;
    setAttaching(false);
    if (result.error !== null) {
      Dialog.alert(m(msg("Could not attach image")), result.error);
      return;
    }
    props.onClose();
    returnToThread(thread);
  };

  return (
    <Modal
      animationType="fade"
      presentationStyle="fullScreen"
      onRequestClose={props.onClose}
      statusBarTranslucent
      navigationBarTranslucent
    >
      {/* The screen underneath counts its own header in its insets. */}
      <SafeAreaProvider style={{ flex: 1 }}>
        <View className="flex-1 bg-card">
          <SafeAreaView style={{ flex: 1 }}>
            <SheetHeader presentation="inline" title={m(annotateRender)} onClose={props.onClose} />
            <View className="flex-1" style={{ backgroundColor: theme.variables["--background"] }}>
              {page === null ? null : (
                <WebView<object>
                  ref={webView}
                  source={{ html: page }}
                  originWhitelist={["about:blank"]}
                  accessibilityLabel={source.name}
                  style={{ flex: 1, backgroundColor: "transparent" }}
                  bounces={false}
                  contentInsetAdjustmentBehavior="never"
                  setDisplayZoomControls={false}
                  onLoadEnd={() => {
                    setReady(true);
                    post(tool);
                  }}
                  onContentProcessDidTerminate={props.onClose}
                  onRenderProcessGone={props.onClose}
                  onMessage={({ nativeEvent }) => {
                    const message: unknown = JSON.parse(nativeEvent.data);
                    const image = readAnnotatedImage(message);
                    if (image !== undefined) void attach(image);
                    else setTargets((current) => readHtmlRenderAnnotation(message) ?? current);
                  }}
                />
              )}
              {ready && !attaching ? null : (
                <View pointerEvents="none" className="absolute inset-0 items-center justify-center">
                  <AppActivityIndicator />
                </View>
              )}
            </View>
            <AnnotationToolbar
              actions={mobileImageAnnotationActions(tool, targets, ready && !locked)}
              onAction={(id) => {
                if (id === "attach") askComment();
                else if (id === "draw" || id === "region") {
                  setTool(id);
                  post(id);
                } else if (id === "undo") post(id);
              }}
              className="my-2 self-center"
            />
          </SafeAreaView>
        </View>
      </SafeAreaProvider>
    </Modal>
  );
}
