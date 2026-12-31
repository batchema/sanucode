import { useAtomValue } from "@effect/atom-react";
import {
  type CanvasImage,
  type CanvasPageHost,
  canvasPageUrl,
  hostCanvasPage,
} from "@t3tools/client-runtime/canvas-bridge";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type CanvasChoice,
  canvasImageName,
  defaultCanvas,
  nextCanvasTitle,
} from "@t3tools/client-runtime/state/canvas";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { msg } from "gt-i18n";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";

import { useLocale, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { canvasEnvironment, canvasSession, newCanvasId } from "../../state/canvas.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { environmentSession } from "../../state/server.ts";
import { ActivityIndicator } from "../../ui/ActivityIndicator.tsx";
import { useBottomInset } from "../../ui/bottomInsets.ts";
import { type MenuItem, NavigationBar } from "../../ui/NavigationBar.tsx";
import { useSafeArea } from "../../ui/safeArea.ts";
import { useTheme } from "../../ui/theme.ts";
import { alert, confirmAlert, prompt } from "../../ui/uikit.ts";
import { type PostToPage, WebView } from "../../ui/WebView.tsx";
import { returnToAnnotationThread } from "../files/openImagePreview.ts";
import { ListMessage } from "../forge/ForgeUI.tsx";
import { attachCanvasImage } from "./Composer.tsx";

/** apps/mobile's ThreadCanvasScreen: the thread's newest canvas, or a blank one without any. */
export function ThreadCanvasScreen() {
  const { environmentId, threadId } = useRoute().params as DetailRoutes["ThreadCanvas"];
  const m = useMessages();
  const theme = useTheme();
  const list = useAtomValue(canvasEnvironment.list({ environmentId, input: { threadId } }));
  const canvases = AsyncResult.getOrElse(list, () => null)?.canvases ?? null;
  const [chosen, setChosen] = useState<CanvasChoice | null>(null);
  const blank = (): CanvasChoice => ({
    id: newCanvasId(),
    title: nextCanvasTitle(m(msg("Canvas")), [...(canvases ?? []), ...(chosen ? [chosen] : [])]),
  });
  if (chosen === null && canvases !== null) setChosen(defaultCanvas(canvases, blank()));

  if (chosen === null) {
    return (
      <View
        layout={{ flex: 1, alignItems: "center", justifyContent: "center" }}
        style={{ background: theme.screen }}
      >
        <NavigationBar title={{ text: m(msg("Canvas")) }} />
        <ActivityIndicator />
      </View>
    );
  }
  return (
    <ThreadCanvas
      key={chosen.id}
      thread={{ environmentId, threadId }}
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
  readonly thread: ScopedThreadRef;
  readonly canvas: CanvasChoice;
  readonly canvases: ReadonlyArray<CanvasChoice>;
  readonly onChoose: (canvas: CanvasChoice) => void;
  readonly onNew: () => void;
  readonly onGone: () => void;
}) {
  const { thread, canvas, canvases } = props;
  const { environmentId, threadId } = thread;
  const m = useMessages();
  const theme = useTheme();
  const insets = useSafeArea("top", "left", "right");
  const bottomInset = useBottomInset();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const host = useRef<CanvasPageHost | null>(null);
  const open = useRef<AbortController>(null);
  const [ready, setReady] = useState(false);
  const [attaching, setAttaching] = useState(false);
  const canOperate = useAtomValue(canvasEnvironment.save.permissionAtom(environmentId));
  const saved = canvases.find(({ id }) => id === canvas.id);
  const title = saved?.title ?? canvas.title;
  const session = canvasSession(appAtomRegistry, {
    environmentId,
    threadId,
    canvasId: canvas.id,
    title,
  });
  const status = useSyncExternalStore(session.outbox.subscribe, session.outbox.status);

  // An image must not join the draft after this screen closes.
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
      alert(m(msg("Draw something first")), "");
      return;
    }
    const { error } = await attachCanvasImage(thread, {
      name: canvasImageName(title),
      image,
      signal,
    }).catch(() => ({ error: m(msg("Try again.")) }));
    if (signal.aborted) return;
    setAttaching(false);
    if (error === null) returnToAnnotationThread(navigation);
    else alert(m(msg("Could not add the canvas to the chat")), error);
  };

  const rename = async () => {
    const value = await prompt({
      title: m(msg("Rename canvas")),
      initialValue: title,
      confirmText: m(msg("Rename")),
    });
    const next = value?.trim().slice(0, 100) ?? "";
    if (next === "" || next === title) return;
    if (!saved) return props.onChoose({ id: canvas.id, title: next });
    const result = await runAtomCommand(
      appAtomRegistry,
      canvasEnvironment.rename,
      { environmentId, input: { threadId, canvasId: canvas.id, title: next } },
      { reportFailure: false },
    );
    if (result._tag === "Success" || isAtomCommandInterrupted(result)) return;
    alert(
      m(msg("Could not rename the canvas")),
      thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "",
    );
  };
  const remove = async () => {
    const confirmed = await confirmAlert({
      title: m(msg`Delete canvas "${{ title }}"?`),
      message: m(msg("This permanently deletes its drawing.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (!confirmed) return;
    const result = await runAtomCommand(
      appAtomRegistry,
      canvasEnvironment.delete,
      { environmentId, input: { threadId, canvasId: canvas.id } },
      { reportFailure: false },
    );
    if (result._tag === "Success") props.onGone();
    else if (!isAtomCommandInterrupted(result)) {
      alert(
        m(msg("Could not delete the canvas")),
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? "",
      );
    }
  };

  const items: MenuItem[] = canvases.map((entry) => ({
    id: entry.id,
    title: entry.title,
    icon: "paintbrush",
    selected: entry.id === canvas.id,
    onPress: () => props.onChoose(entry),
  }));
  if (canOperate) {
    items.push(
      { id: "new-canvas", title: m(msg("New canvas")), icon: "plus", onPress: props.onNew },
      {
        id: "rename-canvas",
        title: m(msg("Rename")),
        icon: "pencil",
        onPress: () => void rename(),
      },
    );
    if (saved) {
      items.push({
        id: "delete-canvas",
        title: m(msg("Delete")),
        icon: "trash",
        destructive: true,
        onPress: () => void remove(),
      });
    }
  }

  return (
    <View
      layout={{
        flex: 1,
        paddingTop: insets.top,
        paddingBottom: bottomInset,
        paddingLeft: insets.left,
        paddingRight: insets.right,
      }}
      style={{ background: theme.screen }}
    >
      <NavigationBar
        title={{
          text: title,
          ...(status === "failed" ? { subtitle: m(msg("Not saved. Trying again…")) } : {}),
        }}
        {...(ready && !attaching
          ? {
              actions: {
                items: [{ id: "attach", title: m(msg("Add to chat")), systemImage: "plus.bubble" }],
                onSelect: () => {
                  setAttaching(true);
                  host.current?.exportImage();
                },
              },
            }
          : {})}
        menu={{ title: m(msg("Canvases")), items }}
      />
      <CanvasPage
        environmentId={environmentId}
        session={session}
        hostRef={host}
        readOnly={!canOperate}
        busy={!ready || attaching}
        onReadyChange={setReady}
        onImage={(image) => void attach(image)}
        onDeleted={props.onGone}
      />
    </View>
  );
}

/** The web editor, whose reads and saves go over this app's own connection. */
function CanvasPage(props: {
  readonly environmentId: EnvironmentId;
  readonly session: ReturnType<typeof canvasSession>;
  readonly hostRef: { current: CanvasPageHost | null };
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly onReadyChange: (ready: boolean) => void;
  readonly onImage: (image: CanvasImage | null) => void;
  readonly onDeleted: () => void;
}) {
  const { session, hostRef, readOnly } = props;
  const m = useMessages();
  const theme = useTheme();
  const locale = useLocale();
  const { appearance } = theme;
  const connection = Option.getOrNull(
    useAtomValue(environmentSession.preparedConnectionValueAtom(props.environmentId)),
  );
  const post = useRef<PostToPage | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [failed, setFailed] = useState(false);
  const url = connection ? canvasPageUrl(connection.httpBaseUrl) : null;

  const reload = () => {
    props.onReadyChange(false);
    setFailed(false);
    setAttempt((current) => current + 1);
  };
  const onReady = useEffectEvent(() => props.onReadyChange(true));
  const onImage = useEffectEvent((image: CanvasImage | null) => props.onImage(image));
  const onDeleted = useEffectEvent(() => props.onDeleted());

  useEffect(() => {
    const host = hostCanvasPage(session, {
      post: (message) => post.current?.(message),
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
  useEffect(
    () => hostRef.current?.configure({ appearance, locale, readOnly }),
    [hostRef, appearance, locale, readOnly],
  );

  if (failed) {
    return (
      <ListMessage
        icon="paintbrush"
        title={m(msg("Could not open the canvas"))}
        detail={m(msg("Check the connection to this environment, then try again."))}
        actionLabel={m(msg("Try again"))}
        onAction={reload}
      />
    );
  }
  return (
    <View layout={{ flex: 1 }}>
      {url === null ? null : (
        <WebView
          key={attempt}
          source={{ url }}
          opensLinksExternally
          blocksBackSwipe
          layout={{ flex: 1 }}
          onAttach={(next) => {
            post.current = next;
            return () => {
              if (post.current === next) post.current = null;
            };
          }}
          onMessage={(data) => hostRef.current?.receive(data)}
          onLoadError={() => {
            props.onReadyChange(false);
            setFailed(true);
          }}
          onTerminate={reload}
        />
      )}
      {props.busy ? (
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
      ) : null}
    </View>
  );
}
