import { useAtomValue } from "@effect/atom-react";
import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import {
  type CanvasImage,
  type CanvasPageHost,
  canvasPageUrl,
  hostCanvasPage,
} from "@t3tools/client-runtime/canvas-bridge";
import { errorDisplayMessage, thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type CanvasChoice,
  canvasImageName,
  defaultCanvas,
  nextCanvasTitle,
} from "@t3tools/client-runtime/state/canvas";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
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
import { appAtomRegistry } from "../../state/atom-registry";
import { canvasEnvironment, canvasSession, newCanvasId } from "../../state/canvas";
import { attachCanvasImage } from "../../state/imageAnnotations";
import { usePreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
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
  const [chosen, setChosen] = useState<CanvasChoice | null>(null);
  const blank = (): CanvasChoice => ({
    id: newCanvasId(),
    title: nextCanvasTitle(gt`Canvas`, [...(canvases ?? []), ...(chosen ? [chosen] : [])]),
  });
  if (chosen === null && canvases !== null) setChosen(defaultCanvas(canvases, blank()));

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
      onNew={() => setChosen(blank())}
      onGone={() => {
        const next = defaultCanvas(canvases ?? [], blank(), chosen.id);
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
  const host = useRef<CanvasPageHost>(null);
  const open = useRef<AbortController>(null);
  const [ready, setReady] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const canOperate = useAtomValue(canvasEnvironment.save.permissionAtom(environmentId));
  const renameCanvas = useAtomCommand(canvasEnvironment.rename, { reportFailure: false });
  const deleteCanvas = useAtomCommand(canvasEnvironment.delete, { reportFailure: false });
  const saved = canvases.find(({ id }) => id === canvas.id);
  const title = saved?.title ?? canvas.title;
  const session = canvasSession(appAtomRegistry, {
    environmentId,
    threadId,
    canvasId: canvas.id,
    title,
  });
  const status = useSyncExternalStore(session.outbox.subscribe, session.outbox.status);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- an image must not join the draft after this screen closes
  useEffect(() => {
    const controller = new AbortController();
    open.current = controller;
    return () => controller.abort();
  }, []);

  const attach = async (image: CanvasImage | null) => {
    const signal = open.current?.signal;
    if (!signal || signal.aborted) return;
    if (image === null) {
      setAttaching(false);
      Dialog.alert(gt`Draw something first`);
      return;
    }
    const thread = { environmentId, threadId };
    const { error } = await attachCanvasImage(thread, {
      name: canvasImageName(title),
      image,
      signal,
    }).catch((cause: unknown) => ({
      error: errorDisplayMessage(cause, m) ?? m(msg("Try again.")),
    }));
    if (signal.aborted) return;
    setAttaching(false);
    if (error === null) returnToThread(thread);
    else Dialog.alert(gt`Could not add the canvas to the chat`, error);
  };

  const rename = async (value: string) => {
    const next = value.trim().slice(0, 100);
    if (next === "" || next === title) return;
    if (!saved) return props.onChoose({ id: canvas.id, title: next });
    const result = await renameCanvas({
      environmentId,
      input: { threadId, canvasId: canvas.id, title: next },
    });
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(
      gt`Could not rename the canvas`,
      thrownErrorMessage(squashAtomCommandFailure(result), m),
    );
  };
  const remove = async () => {
    const result = await deleteCanvas({ environmentId, input: { threadId, canvasId: canvas.id } });
    if (result._tag === "Success") props.onGone();
    else if (!isAtomCommandInterrupted(result)) {
      Dialog.alert(
        gt`Could not delete the canvas`,
        thrownErrorMessage(squashAtomCommandFailure(result), m),
      );
    }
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
          onConfirm: (value) => void rename(value),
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
          onConfirm: () => void remove(),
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
            disabled: !ready || attaching,
            loading: attaching,
            onPress: () => {
              setAttaching(true);
              host.current?.exportImage();
            },
          },
        ]}
        menus={[{ title: gt`Canvases`, icon: "ellipsis", items }]}
      />
      <CanvasPage
        environmentId={environmentId}
        title={title}
        session={session}
        hostRef={host}
        readOnly={!canOperate}
        ready={ready}
        onReadyChange={setReady}
        onImage={(image) => void attach(image)}
        onDeleted={props.onGone}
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
  readonly session: ReturnType<typeof canvasSession>;
  readonly hostRef: { current: CanvasPageHost | null };
  readonly readOnly: boolean;
  readonly ready: boolean;
  readonly onReadyChange: (ready: boolean) => void;
  readonly onImage: (image: CanvasImage | null) => void;
  readonly onDeleted: () => void;
}) {
  const { session, hostRef, readOnly } = props;
  const gt = useGT();
  const locale = useLocale();
  const topInset = useContentTopInset();
  const insets = useSafeAreaInsets();
  const { themeAppearance: appearance } = useAppearancePreferences();
  const connection = Option.getOrNull(usePreparedConnection(props.environmentId));
  const webView = useRef<WebView<object>>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const url = connection ? canvasPageUrl(connection.httpBaseUrl) : null;
  // Reconnecting hands out the connection again; only another address loads the page anew.
  const page = url === null ? null : pathOf(url);

  const reload = () => {
    props.onReadyChange(false);
    setFailed(false);
    setAttempt((current) => current + 1);
  };
  const fail = () => {
    props.onReadyChange(false);
    setFailed(true);
  };
  const cutLoad = useCutWebViewLoad(fail);
  const onReady = useEffectEvent(() => props.onReadyChange(true));
  const onImage = useEffectEvent((image: CanvasImage | null) => props.onImage(image));
  const onDeleted = useEffectEvent(() => props.onDeleted());

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- connects the page to the canvas's event stream
  useEffect(() => {
    const host = hostCanvasPage(session, {
      post: (message) =>
        webView.current?.injectJavaScript(
          `window.postMessage(${JSON.stringify(message)}, "*"); true;`,
        ),
      onReady: () => onReady(),
      onImage: (image) => onImage(image),
      onDeleted: () => onDeleted(),
    });
    hostRef.current = host;
    return () => {
      hostRef.current = null;
      host.dispose();
    };
  }, [session, hostRef]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells the page about the app's appearance and permissions
  useEffect(
    () => hostRef.current?.configure({ appearance, locale, readOnly }),
    [hostRef, appearance, locale, readOnly],
  );

  if (failed) {
    return (
      <View className="flex-1 items-center justify-center">
        <EmptyState
          variant="plain"
          title={gt`Could not open the canvas`}
          detail={gt`Check the connection to this environment, then try again.`}
          actionLabel={gt`Try again`}
          onAction={reload}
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
          onMessage={({ nativeEvent }) => hostRef.current?.receive(nativeEvent.data)}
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
          onError={fail}
          onHttpError={(event) => {
            if (pathOf(event.nativeEvent.url) === page) fail();
          }}
          onContentProcessDidTerminate={reload}
          onRenderProcessGone={reload}
        />
      )}
      {props.ready ? null : (
        <View className="absolute inset-0 items-center justify-center bg-screen">
          <AppActivityIndicator />
        </View>
      )}
    </View>
  );
}
