import { useAtomValue } from "@effect/atom-react";
import { type CanvasImage, canvasPageUrl } from "@t3tools/client-runtime/canvas-bridge";
import {
  type CanvasNotice,
  type CanvasScreenPorts,
  createCanvasScreen,
} from "@t3tools/client-runtime/canvas-screen";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  blankCanvas,
  type CanvasChoice,
  canvasImageName,
  changedCanvasTitle,
  defaultCanvas,
} from "@t3tools/client-runtime/state/canvas";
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
import { randomUUID } from "../../platform/native.ts";
import { canvasEnvironment, canvasSession } from "../../state/canvas.ts";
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
  const blank = (shown: CanvasChoice | null) =>
    blankCanvas(randomUUID(), m(msg("Canvas")), [...(canvases ?? []), ...(shown ? [shown] : [])]);
  const [chosen, setChosen] = useState(() =>
    canvases === null ? null : defaultCanvas(canvases, blank(null)),
  );
  if (chosen === null && canvases !== null) setChosen(defaultCanvas(canvases, blank(null)));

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
      onNew={() => setChosen(blank(chosen))}
      onGone={() => {
        const next = defaultCanvas(canvases ?? [], blank(chosen), chosen.id);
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
  const canOperate = useAtomValue(canvasEnvironment.save.permissionAtom(environmentId));
  const saved = canvases.find(({ id }) => id === canvas.id);
  const title = saved?.title ?? canvas.title;
  const [session] = useState(() =>
    canvasSession(appAtomRegistry, { environmentId, threadId, canvasId: canvas.id, title }),
  );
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
  const idle = page === "ready" && !attaching;

  const attach = (image: CanvasImage, signal: AbortSignal) =>
    attachCanvasImage(thread, { name: canvasImageName(title), image, signal }).catch(() => ({
      error: m(msg("Try again.")),
    }));
  const notify = (notice: CanvasNotice) => {
    switch (notice.type) {
      case "nothing-drawn":
        return alert(m(msg("Draw something first")), "");
      case "attach-failed":
        return alert(m(msg("Could not add the canvas to the chat")), notice.message);
      case "rename-failed":
        return alert(
          m(msg("Could not rename the canvas")),
          thrownErrorMessage(notice.error, m) ?? "",
        );
      case "delete-failed":
        return alert(
          m(msg("Could not delete the canvas")),
          thrownErrorMessage(notice.error, m) ?? "",
        );
    }
  };
  const rename = async () => {
    const value = await prompt({
      title: m(msg("Rename canvas")),
      initialValue: title,
      confirmText: m(msg("Rename")),
    });
    const next = changedCanvasTitle(value ?? "", title);
    if (next === null) return;
    if (saved) await screen.rename(next);
    else props.onChoose({ id: canvas.id, title: next });
  };
  const remove = async () => {
    const confirmed = await confirmAlert({
      title: m(msg`Delete canvas "${{ title }}"?`),
      message: m(msg("This permanently deletes its drawing.")),
      confirmTitle: m(msg("Delete")),
      destructive: true,
    });
    if (confirmed) await screen.remove();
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
        {...(idle
          ? {
              actions: {
                items: [{ id: "attach", title: m(msg("Add to chat")), systemImage: "plus.bubble" }],
                onSelect: screen.addToChat,
              },
            }
          : {})}
        menu={{ title: m(msg("Canvases")), items }}
      />
      <CanvasPage
        environmentId={environmentId}
        screen={screen}
        readOnly={!canOperate}
        busy={!idle}
        attach={attach}
        onAttached={() => returnToAnnotationThread(navigation)}
        onNotice={notify}
        onGone={props.onGone}
      />
    </View>
  );
}

/** The web editor, whose reads and saves go over this app's own connection. */
function CanvasPage(props: {
  readonly environmentId: EnvironmentId;
  readonly screen: ReturnType<typeof createCanvasScreen>;
  readonly readOnly: boolean;
  readonly busy: boolean;
  readonly attach: CanvasScreenPorts["attach"];
  readonly onAttached: () => void;
  readonly onNotice: (notice: CanvasNotice) => void;
  readonly onGone: () => void;
}) {
  const { screen, readOnly } = props;
  const m = useMessages();
  const theme = useTheme();
  const locale = useLocale();
  const { appearance } = theme;
  const connection = Option.getOrNull(
    useAtomValue(environmentSession.preparedConnectionValueAtom(props.environmentId)),
  );
  const post = useRef<PostToPage | null>(null);
  const { page, attempt } = useSyncExternalStore(screen.subscribe, screen.state);
  const url = connection ? canvasPageUrl(connection.httpBaseUrl) : null;

  const attach = useEffectEvent(props.attach);
  const onAttached = useEffectEvent(props.onAttached);
  const onNotice = useEffectEvent(props.onNotice);
  const onGone = useEffectEvent(props.onGone);

  useEffect(
    () =>
      screen.open({
        post: (message) => post.current?.(message),
        attach: (image, signal) => attach(image, signal),
        onAttached: () => onAttached(),
        onNotice: (notice) => onNotice(notice),
        onGone: () => onGone(),
      }),
    [screen],
  );
  useEffect(
    () => screen.configure({ appearance, locale, readOnly }),
    [screen, appearance, locale, readOnly],
  );

  if (page === "failed") {
    return (
      <ListMessage
        icon="paintbrush"
        title={m(msg("Could not open the canvas"))}
        detail={m(msg("Check the connection to this environment, then try again."))}
        actionLabel={m(msg("Try again"))}
        onAction={screen.reload}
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
          onMessage={screen.receive}
          onLoadError={screen.fail}
          onTerminate={screen.reload}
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
