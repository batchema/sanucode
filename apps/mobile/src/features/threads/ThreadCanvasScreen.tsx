import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { type CanvasImage, canvasPageUrl } from "@t3tools/client-runtime/canvas-bridge";
import {
  type CanvasNotice,
  type CanvasScreenPorts,
  createCanvasScreen,
} from "@t3tools/client-runtime/canvas-screen";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  blankCanvas,
  type CanvasChoice,
  canvasImageName,
  changedCanvasTitle,
  defaultCanvas,
} from "@t3tools/client-runtime/state/canvas";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg, useGT, useLocale, useMessages } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { WebView } from "react-native-webview";

import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { AppBar } from "../../components/ui/AppBar";
import type { AppBarMenuItem } from "../../components/ui/AppBar.types";
import * as Dialog from "../../components/ui/Dialog";
import { EmptyState } from "../../components/ui/EmptyState";
import { useContentTopInset } from "../../components/ui/useBarInset";
import { tryOpenWebLink } from "../../lib/openExternalUrl";
import { useCutWebViewLoad } from "../../lib/useCutWebViewLoad";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { canvasEnvironment, canvasSession } from "../../state/canvas";
import { attachCanvasImage } from "../../state/imageAnnotations";
import { usePreparedConnection } from "../../state/session";
import { useAppearancePreferences } from "../settings/appearance/AppearancePreferencesProvider";
import { useReturnToThread } from "./thread-inspector-navigation";

type ThreadCanvasScreenProps = StaticScreenProps<{
  readonly environmentId: string;
  readonly threadId: string;
}>;

/** The thread's canvases, full screen: the newest one, or a blank one for a thread without any. */
export function ThreadCanvasScreen({ route }: ThreadCanvasScreenProps) {
  const environmentId = EnvironmentId.make(route.params.environmentId);
  const threadId = ThreadId.make(route.params.threadId);
  const gt = useGT();
  const navigation = useNavigation();
  const list = useAtomValue(canvasEnvironment.list({ environmentId, input: { threadId } }));
  const canvases = AsyncResult.getOrElse(list, () => null)?.canvases ?? null;
  const blank = (shown: CanvasChoice | null) =>
    blankCanvas(uuidv4(), gt`Canvas`, [...(canvases ?? []), ...(shown ? [shown] : [])]);
  const [chosen, setChosen] = useState(() =>
    canvases === null ? null : defaultCanvas(canvases, blank(null)),
  );
  if (chosen === null && canvases !== null) setChosen(defaultCanvas(canvases, blank(null)));

  if (chosen === null) {
    return (
      <View className="flex-1 bg-screen">
        <AppBar title={gt`Canvas`} onClose={() => navigation.goBack()} />
        <View className="flex-1 items-center justify-center">
          <AppActivityIndicator />
        </View>
      </View>
    );
  }
  return (
    <ThreadCanvas
      key={chosen.id}
      environmentId={environmentId}
      threadId={threadId}
      canvas={chosen}
      canvases={canvases ?? []}
      onChoose={setChosen}
      onNew={() => setChosen(blank(chosen))}
      onGone={() => {
        const next = defaultCanvas(canvases ?? [], blank(chosen), chosen.id);
        setChosen((current) => (current?.id === chosen.id ? next : current));
      }}
    />
  );
}

function ThreadCanvas(props: {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly canvas: CanvasChoice;
  readonly canvases: ReadonlyArray<CanvasChoice>;
  readonly onChoose: (canvas: CanvasChoice) => void;
  readonly onNew: () => void;
  readonly onGone: () => void;
}) {
  const { environmentId, threadId, canvas, canvases } = props;
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const returnToThread = useReturnToThread();
  const canOperate = useAtomValue(canvasEnvironment.save.permissionAtom(environmentId));
  const saved = canvases.find(({ id }) => id === canvas.id);
  const title = saved?.title ?? canvas.title;
  const [session] = useState(() =>
    canvasSession(appAtomRegistry, { environmentId, threadId, canvasId: canvas.id, title }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- names the canvas its first save creates
  useEffect(() => session.setTitle(title), [session, title]);
  const status = useSyncExternalStore(session.outbox.subscribe, session.outbox.status);

  const [screen] = useState(() =>
    createCanvasScreen({
      registry: appAtomRegistry,
      atoms: canvasEnvironment,
      session,
      target: { environmentId, threadId, canvasId: canvas.id },
    }),
  );
  const { page, attaching } = useSyncExternalStore(screen.subscribe, screen.state);

  const attach = (image: CanvasImage, signal: AbortSignal) =>
    attachCanvasImage(
      { environmentId, threadId },
      { name: canvasImageName(title), image, signal },
    ).catch((cause: unknown) => ({
      error: errorDisplayMessage(cause, m) ?? m(msg("Try again.")),
    }));
  const notify = (notice: CanvasNotice) => {
    switch (notice.type) {
      case "nothing-drawn":
        return Dialog.alert(gt`Draw something first`);
      case "attach-failed":
        return Dialog.alert(gt`Could not add the canvas to the chat`, notice.message);
      case "rename-failed":
        return Dialog.alert(gt`Could not rename the canvas`, thrownErrorMessage(notice.error, m));
      case "delete-failed":
        return Dialog.alert(gt`Could not delete the canvas`, thrownErrorMessage(notice.error, m));
    }
  };
  const rename = (value: string) => {
    const next = changedCanvasTitle(value, title);
    if (next === null) return;
    if (saved) void screen.rename(next);
    else props.onChoose({ id: canvas.id, title: next });
  };

  const items: AppBarMenuItem[] = [
    {
      id: "canvases",
      inline: true,
      items: [
        ...canvases.map((entry) => ({
          id: entry.id,
          title: entry.title,
          selected: entry.id === canvas.id,
          onPress: () => props.onChoose(entry),
        })),
        ...(canOperate
          ? [{ id: "new-canvas", title: gt`New canvas`, icon: "plus", onPress: props.onNew }]
          : []),
      ],
    },
  ];
  if (canOperate) {
    items.push({
      id: "rename-canvas",
      title: gt`Rename`,
      icon: "pencil",
      onPress: () =>
        void Dialog.prompt({
          title: gt`Rename canvas`,
          initialValue: title,
          confirmText: gt`Rename`,
          onConfirm: rename,
        }),
    });
  }
  if (canOperate && saved) {
    items.push({
      id: "delete-canvas",
      title: gt`Delete`,
      icon: "trash",
      destructive: true,
      onPress: () =>
        void Dialog.confirm({
          title: gt`Delete canvas "${{ title }}"?`,
          message: gt`This permanently deletes its drawing.`,
          confirmText: gt`Delete`,
          destructive: true,
          onConfirm: () => void screen.remove(),
        }),
    });
  }

  return (
    <View className="flex-1 bg-screen">
      <AppBar
        title={title}
        subtitle={status === "failed" ? gt`Not saved. Trying again…` : null}
        onClose={() => navigation.goBack()}
        actions={[
          {
            accessibilityLabel: gt`Add to chat`,
            icon: "plus.bubble",
            disabled: page !== "ready" || attaching,
            loading: attaching,
            onPress: screen.addToChat,
          },
        ]}
        menus={[{ title: gt`Canvases`, icon: "ellipsis", items }]}
      />
      <CanvasPage
        environmentId={environmentId}
        title={title}
        screen={screen}
        readOnly={!canOperate}
        attach={attach}
        onAttached={() => returnToThread({ environmentId, threadId })}
        onNotice={notify}
        onGone={props.onGone}
      />
    </View>
  );
}

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname;
  } catch {
    return null;
  }
};

/** The web editor, whose reads and saves go over this app's own connection. */
function CanvasPage(props: {
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly screen: ReturnType<typeof createCanvasScreen>;
  readonly readOnly: boolean;
  readonly attach: CanvasScreenPorts["attach"];
  readonly onAttached: () => void;
  readonly onNotice: (notice: CanvasNotice) => void;
  readonly onGone: () => void;
}) {
  const { screen, readOnly } = props;
  const gt = useGT();
  const locale = useLocale();
  const topInset = useContentTopInset();
  const insets = useSafeAreaInsets();
  const { themeAppearance: appearance } = useAppearancePreferences();
  const connection = Option.getOrNull(usePreparedConnection(props.environmentId));
  const webView = useRef<WebView<object>>(null);
  const { page: load, attempt } = useSyncExternalStore(screen.subscribe, screen.state);
  const url = connection ? canvasPageUrl(connection.httpBaseUrl) : null;
  // Reconnecting hands out the connection again; only another address loads the page anew.
  const page = url === null ? null : pathOf(url);

  const cutLoad = useCutWebViewLoad(screen.fail);
  const attach = useEffectEvent(props.attach);
  const onAttached = useEffectEvent(props.onAttached);
  const onNotice = useEffectEvent(props.onNotice);
  const onGone = useEffectEvent(props.onGone);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the page to the canvas's event stream
  useEffect(
    () =>
      screen.open({
        post: (message) =>
          webView.current?.injectJavaScript(
            `window.postMessage(${JSON.stringify(message)}, "*"); true;`,
          ),
        attach: (image, signal) => attach(image, signal),
        onAttached: () => onAttached(),
        onNotice: (notice) => onNotice(notice),
        onGone: () => onGone(),
      }),
    [screen],
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the page about the app's appearance and permissions
  useEffect(
    () => screen.configure({ appearance, locale, readOnly }),
    [screen, appearance, locale, readOnly],
  );

  if (load === "failed") {
    return (
      <View className="flex-1 items-center justify-center">
        <EmptyState
          variant="plain"
          title={gt`Could not open the canvas`}
          detail={gt`Check the connection to this environment, then try again.`}
          actionLabel={gt`Try again`}
          onAction={screen.reload}
        />
      </View>
    );
  }
  return (
    <View className="flex-1" style={{ paddingTop: topInset, paddingBottom: insets.bottom }}>
      {url === null ? null : (
        <WebView<object>
          key={attempt}
          ref={webView}
          source={{ uri: url }}
          originWhitelist={["*"]}
          accessibilityLabel={props.title}
          style={{ flex: 1, backgroundColor: "transparent" }}
          bounces={false}
          overScrollMode="never"
          contentInsetAdjustmentBehavior="never"
          setDisplayZoomControls={false}
          textZoom={100}
          hideKeyboardAccessoryView
          keyboardDisplayRequiresUserAction={false}
          allowFileAccess={false}
          mixedContentMode="never"
          onMessage={({ nativeEvent }) => screen.receive(nativeEvent.data)}
          onShouldStartLoadWithRequest={(request) => {
            if (!request.isTopFrame || pathOf(request.url) === page) return true;
            void tryOpenWebLink(request.url, "file-preview");
            return false;
          }}
          onOpenWindow={(event) => {
            void tryOpenWebLink(event.nativeEvent.targetUrl, "file-preview");
          }}
          onLoadStart={cutLoad.handleLoadStart}
          onLoadProgress={cutLoad.handleLoadProgress}
          onLoadEnd={cutLoad.handleLoadEnd}
          onError={screen.fail}
          onHttpError={(event) => {
            if (pathOf(event.nativeEvent.url) === page) screen.fail();
          }}
          onContentProcessDidTerminate={screen.reload}
          onRenderProcessGone={screen.reload}
        />
      )}
      {load === "ready" ? null : (
        <View className="absolute inset-0 items-center justify-center bg-screen">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}
