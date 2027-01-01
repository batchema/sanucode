import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  isAtomCommandInterrupted,
  settlePromise,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { canvasImageName } from "@t3tools/client-runtime/state/canvas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import {
  ChevronDownIcon,
  MessageSquarePlusIcon,
  PlusIcon,
  ShapesIcon,
  Trash2Icon,
} from "lucide-react";
import { T, useGT, useLocale, useMessages } from "gt-react";
import { use, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { readLocalApi } from "~/localApi";
import { useRenderedAppearance } from "~/hooks/useTheme";
import { openNewCanvas } from "~/hooks/useThreadCanvases";
import { textDirection } from "~/textDirection";
import { type CanvasSurface, useRightPanelStore } from "~/rightPanelStore";
import { canvasEnvironment } from "~/state/canvas";
import { canvasSession } from "~/state/canvasSession";
import { useAtomCommand } from "~/state/use-atom-command";
import { useClosedViewStore } from "../../closedViewStore";
import { ChatTools } from "../chat/ChatTools";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { toastManager } from "../ui/toast";
import { CanvasEditor, type CanvasEditorHandle } from "./CanvasEditor";

export function CanvasPanel(props: {
  /** The thread the canvas is under: `surfaceOwnerRef` of its tab, never a workspace's layout. */
  readonly threadRef: ScopedThreadRef;
  readonly surface: CanvasSurface;
  readonly onClose: () => void;
}) {
  const { threadRef, surface } = props;
  const { environmentId, threadId } = threadRef;
  const { canvasId } = surface;
  const gt = useGT();
  const m = useMessages();
  const locale = useLocale();
  const appearance = useRenderedAppearance();
  const registry = use(RegistryContext);
  const tools = use(ChatTools);
  const editor = useRef<CanvasEditorHandle>(null);
  const [exporting, setExporting] = useState(false);
  const canOperate = useAtomValue(canvasEnvironment.save.permissionAtom(environmentId));
  const deleteCanvas = useAtomCommand(canvasEnvironment.delete, { reportFailure: false });
  const list = useAtomValue(canvasEnvironment.list({ environmentId, input: { threadId } }));
  const canvases = AsyncResult.getOrElse(list, () => null)?.canvases ?? [];
  const [session] = useState(() =>
    canvasSession(registry, { environmentId, threadId, canvasId, title: surface.title }),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- names the canvas its first save creates
  useEffect(() => session.setTitle(surface.title), [session, surface.title]);
  const status = useSyncExternalStore(session.outbox.subscribe, session.outbox.status);
  const saved = canvases.some(({ id }) => id === canvasId);

  const forget = () => useClosedViewStore.getState().forgetPanelTab(surface.id);
  const close = () => {
    props.onClose();
    forget();
  };

  const addToChat = async () => {
    if (exporting) return;
    setExporting(true);
    const result = await settlePromise(async () => {
      const image = await editor.current?.exportImage();
      if (!image) return "empty";
      const added = await tools?.attachFile?.(
        new File([image], canvasImageName(surface.title), { type: image.type }),
      );
      return added ? "added" : "refused";
    });
    setExporting(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not add the canvas to the chat` });
    } else if (result.value === "empty") {
      toastManager.add({ type: "info", title: gt`Draw something first` });
    }
  };

  const remove = async () => {
    const api = readLocalApi();
    if (!api) return;
    const confirmed = await settlePromise(() =>
      api.dialogs.confirm(
        [
          gt`Delete canvas "${{ title: surface.title }}"?`,
          gt`This permanently deletes its drawing.`,
        ].join("\n"),
        { variant: "destructive" },
      ),
    );
    if (confirmed._tag === "Failure" || !confirmed.value) return;
    const result = await deleteCanvas({ environmentId, input: { threadId, canvasId } });
    if (result._tag === "Success") close();
    else if (!isAtomCommandInterrupted(result)) {
      toastManager.add({
        type: "error",
        title: gt`Could not delete the canvas`,
        description: thrownErrorMessage(squashAtomCommandFailure(result), m),
      });
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 border-b border-border/60 px-1.5">
        <Menu>
          <MenuTrigger render={<Button variant="ghost" size="xs" />} aria-label={gt`Canvases`}>
            <span className="min-w-0 truncate" dir={textDirection(surface.title)}>
              {surface.title}
            </span>
            <ChevronDownIcon />
          </MenuTrigger>
          <MenuPopup align="start">
            {canvases.map((canvas) => (
              <MenuItem
                key={canvas.id}
                onClick={() => useRightPanelStore.getState().openCanvas(threadRef, canvas, true)}
              >
                <ShapesIcon aria-hidden />
                <span dir={textDirection(canvas.title)}>{canvas.title}</span>
              </MenuItem>
            ))}
            {canvases.length > 0 && canOperate ? <MenuSeparator /> : null}
            {canOperate ? (
              <MenuItem onClick={() => openNewCanvas(registry, threadRef, gt`Canvas`)}>
                <PlusIcon aria-hidden />
                <T>New canvas</T>
              </MenuItem>
            ) : null}
          </MenuPopup>
        </Menu>
        <span className="min-w-0 flex-1 truncate text-xs text-destructive" role="status">
          {status === "failed" ? <T>Not saved. Trying again…</T> : null}
        </span>
        {tools?.attachFile ? (
          <SharedTooltipTrigger
            render={
              <Button
                variant="ghost"
                size="xs"
                aria-disabled={exporting || undefined}
                onClick={() => void addToChat()}
              >
                <MessageSquarePlusIcon />
                <T>Add to chat</T>
              </Button>
            }
            label={gt`Attaches the selection, or the whole canvas, as an image.`}
            side="bottom"
          />
        ) : null}
        {saved && canOperate ? (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={gt`Delete canvas`}
            onClick={() => void remove()}
          >
            <Trash2Icon />
          </Button>
        ) : null}
      </div>
      {/* `application` keeps the editor's single-key tools out of the chat composer. */}
      <div role="application" aria-label={surface.title} className="relative min-h-0 flex-1">
        <CanvasEditor
          key={canvasId}
          ref={editor}
          canvasKey={`${environmentId}:${canvasId}`}
          outbox={session.outbox}
          connect={session.connect}
          appearance={appearance}
          locale={locale}
          readOnly={!canOperate}
          onDeleted={close}
        />
      </div>
    </div>
  );
}
