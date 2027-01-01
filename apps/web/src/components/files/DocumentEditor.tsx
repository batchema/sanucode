import { quoteWriterPassage } from "@t3tools/client-runtime/user-message";
import { useGT } from "gt-react";
import {
  BoldIcon,
  Heading2Icon,
  ItalicIcon,
  LinkIcon,
  ListIcon,
  ListChecksIcon,
  MoveHorizontalIcon,
  QuoteIcon,
  Redo2Icon,
  Undo2Icon,
  MessageCircleIcon,
} from "lucide-react";
import { useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import * as Schema from "effect/Schema";
import { mountEditor, type DocumentHandle } from "virtual:document-editor";
import { composerTargetKey, type DraftId } from "~/composerDraftStore";
import { useComposerHandleContext } from "~/composerHandleContext";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useEnvironmentSpeechInput } from "~/speech/useEnvironmentSpeechInput";
import { TextFieldSpeechControls } from "~/speech/useTextFieldSpeech";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "~/components/ui/select";
import { toastManager } from "~/components/ui/toast";
import { cn, randomUUID } from "~/lib/utils";
import { FileSurfaceAction } from "./fileSurfaceChrome";
import {
  changeFileSaveSession,
  useFileSaveSession,
  type FilePendingListener,
  type FileSaveTarget,
} from "./fileSaveSessions";
import { GoToLineControl } from "./GoToLineControl";
import { markdownPlaces } from "./previewPosition";
import { setProjectFileQueryData } from "./projectFilesQueryState";
import { DocumentAssistant } from "./DocumentAssistant";
import { WriterReview } from "./WriterReview";
import { WriterSelection, type WriterSelectionHandle } from "./WriterSelection";
import { addWriterRequest, replacementFence, useWriterRequests } from "./WriterSuggestions";

const VIM = "Vim";
const DocumentWidth = Schema.Literals(["comfortable", "wide", "full"]);

type Props = FileSaveTarget & {
  contents: string;
  readOnly: boolean;
  composerDraftTarget: ScopedThreadRef | DraftId;
  /** The thread whose replies can propose edits. A draft target can't name it. */
  threadRef?: ScopedThreadRef | undefined;
  onPendingChange: FilePendingListener;
  onUnavailable: () => void;
  /** Names the file in the place memory it shares with the source view. */
  positionKey: string | null;
  /** The line a link opened, marked while it is the one being read. */
  linkedLine: number | null;
  toolbarSlot: HTMLElement | null;
  readSelection: React.Ref<() => string>;
  insertQuote: React.Ref<(quote: string) => void>;
};

export default function DocumentEditor(props: Props) {
  const {
    environmentId,
    cwd,
    relativePath,
    contents,
    readOnly,
    composerDraftTarget,
    onPendingChange,
    positionKey,
  } = props;
  const gt = useGT();
  const container = useRef<HTMLDivElement>(null);
  const handle = useRef<DocumentHandle | null>(null);
  const last = useRef(contents);
  const [selected, setSelected] = useState(false);
  useImperativeHandle(props.readSelection, () => () => handle.current?.selection() ?? "", []);
  useImperativeHandle(
    props.insertQuote,
    () => (quote: string) => {
      // Restore Writer's caret. Its text selection API omits selected nodes such as images.
      handle.current?.insert("");
      const root = container.current;
      const selection = root?.ownerDocument.getSelection();
      if (
        !handle.current ||
        selected ||
        !selection?.isCollapsed ||
        !selection.anchorNode ||
        !root?.contains(selection.anchorNode) ||
        root.querySelector(".ProseMirror-selectednode")
      ) {
        toastManager.add({
          type: "warning",
          title: gt`Place the cursor in the draft without selecting text.`,
        });
        return;
      }
      const node = selection.anchorNode;
      const parent = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
      // Writer accepts literal text in code blocks and Markdown elsewhere. Encode leading
      // indentation so a quoted line can't start an indented code block.
      handle.current.insert(
        parent?.closest("pre")
          ? quote
          : quote
              .replace(/[!-/:-@[-`{-~]/g, "\\$&")
              .replace(/^[ \t]+/gm, (indent) => "&#32;".repeat(indent.length)),
      );
    },
    [gt, selected],
  );
  const [vim, setVim] = useLocalStorage("sanucode.document.vim", false, Schema.Boolean);
  const [width, setWidth] = useLocalStorage("sanucode.document.width", "wide", DocumentWidth);
  const widthLabels = {
    comfortable: gt`Comfortable`,
    wide: gt`Wide`,
    full: gt`Full width`,
  };
  const [chat, setChat] = useState<"closed" | "open" | "hidden">("closed");
  const [version, setVersion] = useState(0);
  const [canGoToLine, setCanGoToLine] = useState(false);
  const [rewriting, setRewriting] = useState<"chat" | "review" | null>(null);
  const selectionActions = useRef<WriterSelectionHandle>(null);
  const composerHandle = useComposerHandleContext();
  useFileSaveSession({ environmentId, cwd, relativePath }, readOnly ? undefined : onPendingChange);
  const onUnavailable = useStableCallback(props.onUnavailable);
  const warnReadOnly = useStableCallback(() => {
    toastManager.add({
      id: "writer-read-only",
      type: "warning",
      title: gt`This file is read-only.`,
    });
  });
  const persist = useStableCallback((markdown: string) => {
    if (readOnly) return warnReadOnly();
    setProjectFileQueryData(environmentId, cwd, relativePath, markdown, last.current);
    last.current = markdown;
    changeFileSaveSession({ environmentId, cwd, relativePath }, markdown);
  });

  const recover = useStableCallback((draft: string) => {
    toastManager.add({
      type: "warning",
      title: gt`The file changed elsewhere. Download your unsaved draft.`,
      description: relativePath,
      timeout: 0,
      actionProps: {
        children: gt`Download`,
        onClick: () => {
          const link = document.createElement("a");
          link.href = URL.createObjectURL(new Blob([draft], { type: "text/markdown" }));
          link.download = relativePath.split(/[\\/]/).at(-1) || relativePath;
          link.click();
          setTimeout(() => URL.revokeObjectURL(link.href), 30_000);
        },
      },
    });
  });
  const rememberPlace = useStableCallback(() => {
    if (!container.current?.offsetHeight) return;
    const place = handle.current?.place?.();
    if (place) markdownPlaces.set(positionKey, { ...place, from: "writer" });
  });
  const restorePlace = useStableCallback(() => {
    const { linkedLine } = props;
    const place =
      markdownPlaces.get(positionKey) ??
      (linkedLine === null ? null : { line: linkedLine, offset: null });
    if (!place) return;
    handle.current?.goToLine?.(place.line, {
      ...(place.offset === null ? {} : { offset: place.offset }),
      mark: place.line === linkedLine,
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize external file replacements, keeping the editor and its undo history for local save echoes
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    if (handle.current && last.current === contents) {
      handle.current.setVim(vim);
      return;
    }
    if (handle.current) {
      rememberPlace();
      const draft = handle.current.destroy({ discard: true });
      if (draft !== null && draft !== contents) recover(draft);
      setSelected(false);
      setVersion((value) => value + 1);
    }
    last.current = contents;
    handle.current = mountEditor(element, {
      markdown: contents,
      vim,
      readOnly,
      onReadOnlyAttempt: warnReadOnly,
      onChange: persist,
      onSelection: setSelected,
      onQuote: (quote) => selectionActions.current?.quote(quote),
    });
    if (readOnly && handle.current && !handle.current.readOnly) {
      handle.current.destroy({ discard: true });
      handle.current = null;
    }
    setCanGoToLine(handle.current?.goToLine !== undefined);
    if (handle.current) restorePlace();
    else onUnavailable();
  }, [
    contents,
    persist,
    onUnavailable,
    readOnly,
    recover,
    rememberPlace,
    restorePlace,
    vim,
    warnReadOnly,
  ]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flush the editor before the passive save lease releases on view or file changes
  useLayoutEffect(
    () => () => {
      rememberPlace();
      handle.current?.destroy();
      handle.current = null;
    },
    [rememberPlace],
  );

  const ownerKey = JSON.stringify(["document", environmentId, cwd, relativePath]);
  const speech = useEnvironmentSpeechInput({
    environmentId,
    ownerKey,
    label: relativePath,
    offerSetup: false,
    readsActivity: false,
    readDraft: () => ({ text: "", selection: { start: 0, end: 0 } }),
    commitDraft: (text) => handle.current?.insert(text),
  });
  const threadRef =
    props.threadRef ?? (typeof composerDraftTarget === "string" ? null : composerDraftTarget);
  const targetKey = composerTargetKey(composerDraftTarget);
  const reviewKey = JSON.stringify([ownerKey, threadRef?.threadId ?? targetKey]);
  const requests = useWriterRequests(reviewKey);
  const addToPrompt = (text: string, send: boolean) => {
    const result = composerHandle?.current?.appendFileQuote(targetKey, text, send);
    if (!result) {
      toastManager.add({
        type: "error",
        title: gt`Unable to add to chat`,
        description: gt`The composer is busy; try again once it is ready.`,
      });
      return false;
    }
    const sent = result === "submitted";
    const chatHidden =
      threadRef !== null &&
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, threadRef)
        .maximized === true;
    toastManager.add({
      type: send && !sent ? "warning" : "success",
      title: sent ? gt`Message sent` : gt`Added to chat draft`,
      ...(send && !sent ? { description: gt`Not sent` } : {}),
      ...(chatHidden
        ? {
            actionProps: {
              children: gt`Show chat`,
              onClick: () => {
                useRightPanelStore.getState().setMaximized(threadRef, false);
                requestAnimationFrame(() => composerHandle?.current?.focusAtEnd());
              },
            },
          }
        : {}),
    });
    return true;
  };
  const actions = [
    ["undo", gt`Undo`, Undo2Icon],
    ["redo", gt`Redo`, Redo2Icon],
    ["heading", gt`Heading`, Heading2Icon],
    ["bold", gt`Bold`, BoldIcon],
    ["italic", gt`Italic`, ItalicIcon],
    ["link", gt`Add link`, LinkIcon],
    ["bulletedList", gt`Bulleted list`, ListIcon],
    ["checklist", gt`Checklist`, ListChecksIcon],
  ] as const;
  const toolbar = (
    <>
      {readOnly ? (
        <span className="px-1.5 text-xs text-muted-foreground">{gt`Read-only`}</span>
      ) : (
        actions.map(([name, label, Icon]) => (
          <FileSurfaceAction key={name} label={label} onPress={() => handle.current?.command(name)}>
            <Icon className="size-3.5" />
          </FileSurfaceAction>
        ))
      )}
      <FileSurfaceAction
        label={VIM}
        pressed={vim}
        onPress={() => {
          setVim(!vim);
        }}
      >
        <span className="font-mono text-2xs">{VIM}</span>
      </FileSurfaceAction>
      <div className="flex flex-1 items-center justify-end">
        {selected ? (
          <FileSurfaceAction
            label={gt`Quote selection in composer`}
            onPress={() => selectionActions.current?.quote()}
          >
            <QuoteIcon className="size-3.5" />
          </FileSurfaceAction>
        ) : null}
        {canGoToLine ? (
          <GoToLineControl
            lineCount={contents.split("\n").length}
            onGo={(line) => handle.current?.goToLine?.(line, { mark: true })}
            // An empty insert returns focus to the text without changing it.
            onDone={() => handle.current?.insert("")}
          />
        ) : null}
        <Select
          value={width}
          onValueChange={(value) => {
            if (value !== null) setWidth(value);
          }}
        >
          <SelectTrigger size="compact" variant="ghost" aria-label={gt`Document width`}>
            <MoveHorizontalIcon />
            <SelectValue>{widthLabels[width]}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false} matchTriggerWidth={false}>
            {DocumentWidth.literals.map((value) => (
              <SelectItem key={value} value={value}>
                {widthLabels[value]}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
        {!readOnly ? (
          <TextFieldSpeechControls speech={{ ...speech, ownerKey, shortcutLabel: null }} />
        ) : null}
        <FileSurfaceAction
          label={gt`Document chat`}
          pressed={chat === "open"}
          onPress={() => setChat(chat === "open" ? "hidden" : "open")}
        >
          <MessageCircleIcon className="size-3.5" />
        </FileSurfaceAction>
      </div>
    </>
  );
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {props.toolbarSlot ? createPortal(toolbar, props.toolbarSlot) : null}
      <div
        ref={container}
        className={cn(
          "min-h-0 flex-1",
          width === "wide" && "[&_.document-page]:max-w-5xl!",
          width === "full" && "[&_.document-page]:max-w-none!",
        )}
      />
      <WriterSelection
        key={`selection-${version}-${targetKey}`}
        ref={selectionActions}
        editor={handle}
        container={container}
        disabled={rewriting !== null}
        readOnly={readOnly}
        environmentId={environmentId}
        documentKey={ownerKey}
        onQuote={(passage, comment, action) => {
          const parts = [quoteWriterPassage(relativePath, passage.markdown)];
          if (comment) parts.push(comment);
          const request = action === "edit" ? { ...passage, id: randomUUID().slice(0, 8) } : null;
          if (request) {
            const { opening, closing } = replacementFence(request);
            parts.push(
              `Reply with replacement Markdown for only the quoted passage, in a code block that opens with ${opening} and closes with ${closing}. I will review it in Sanu Writer, so do not edit the file.`,
            );
          }
          if (!addToPrompt(parts.join("\n\n"), action === "send")) return false;
          if (request) addWriterRequest(reviewKey, request);
          return true;
        }}
      />
      {!readOnly && requests.length > 0 ? (
        <WriterReview
          key={`review-${version}-${reviewKey}`}
          requests={requests}
          threadRef={threadRef}
          documentKey={reviewKey}
          editor={handle}
          container={container}
          blocked={rewriting === "chat"}
          onActiveChange={(active) => setRewriting(active ? "review" : null)}
        />
      ) : null}
      {chat !== "closed" ? (
        <DocumentAssistant
          key={`chat-${version}`}
          open={chat === "open"}
          ownerKey={ownerKey}
          environmentId={environmentId}
          editor={handle}
          selected={selected && !readOnly}
          rewriteBlocked={rewriting === "review"}
          onRewritingChange={(active) => setRewriting(active ? "chat" : null)}
        />
      ) : null}
    </div>
  );
}
