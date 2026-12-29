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
import { useContext, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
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
import { createPositionMemory, PreviewPositionKey } from "./previewPosition";
import { setProjectFileQueryData } from "./projectFilesQueryState";
import { DocumentAssistant } from "./DocumentAssistant";
import { WriterReview } from "./WriterReview";
import { WriterSelection, type WriterSelectionHandle } from "./WriterSelection";
import {
  addWriterRequest,
  quotePassage,
  replacementFence,
  useWriterRequests,
} from "./WriterSuggestions";

const VIM = "Vim";
const DocumentWidth = Schema.Literals(["comfortable", "wide", "full"]);

type Props = FileSaveTarget & {
  contents: string;
  composerDraftTarget: ScopedThreadRef | DraftId;
  /** The thread whose replies can propose edits. A draft target can't name it. */
  threadRef?: ScopedThreadRef | undefined;
  onPendingChange: FilePendingListener;
  onUnavailable: () => void;
  readSelection: React.Ref<() => string>;
  insertQuote: React.Ref<(quote: string) => void>;
};

// Writer's own scroll element inside the editor module's mount.
const WRITER_SCROLLER = ".document-scroll";
const writerScrolls = createPositionMemory<number>();

export default function DocumentEditor(props: Props) {
  const { environmentId, cwd, relativePath, contents, composerDraftTarget, onPendingChange } =
    props;
  const gt = useGT();
  const positionKey = useContext(PreviewPositionKey);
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
  const [rewriting, setRewriting] = useState<"chat" | "review" | null>(null);
  const selectionActions = useRef<WriterSelectionHandle>(null);
  const composerHandle = useComposerHandleContext();
  useFileSaveSession({ environmentId, cwd, relativePath }, onPendingChange);
  const onUnavailable = useStableCallback(props.onUnavailable);
  const persist = useStableCallback((markdown: string) => {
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- synchronize external file replacements, keeping the editor and its undo history for local save echoes
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    if (handle.current && last.current === contents) {
      handle.current.setVim(vim);
      return;
    }
    const restoreTop = handle.current
      ? (element.querySelector<HTMLElement>(WRITER_SCROLLER)?.scrollTop ?? 0)
      : (writerScrolls.get(positionKey) ?? 0);
    if (handle.current) {
      const draft = handle.current.destroy({ discard: true });
      if (draft !== null && draft !== contents) recover(draft);
      setSelected(false);
      setVersion((value) => value + 1);
    }
    last.current = contents;
    handle.current = mountEditor(element, {
      markdown: contents,
      vim,
      onChange: persist,
      onSelection: setSelected,
      onQuote: (quote) => selectionActions.current?.quote(quote),
    });
    if (!handle.current) {
      onUnavailable();
      return;
    }
    const scroller = element.querySelector<HTMLElement>(WRITER_SCROLLER);
    if (!scroller) return;
    // Saved as it scrolls: by unmount, a hidden panel can already report the top.
    scroller.addEventListener("scroll", () => writerScrolls.set(positionKey, scroller.scrollTop), {
      passive: true,
    });
    scroller.scrollTop = restoreTop;
    // Images can grow the page after mount, so restore again once it has laid out.
    requestAnimationFrame(() => {
      if (scroller.isConnected && scroller.scrollTop < restoreTop) scroller.scrollTop = restoreTop;
    });
  }, [contents, persist, onUnavailable, recover, vim, positionKey]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- flush the editor before the passive save lease releases on view or file changes
  useLayoutEffect(
    () => () => {
      handle.current?.destroy();
      handle.current = null;
    },
    [],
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
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b border-border/60 px-2 py-1">
        {actions.map(([name, label, Icon]) => (
          <FileSurfaceAction key={name} label={label} onPress={() => handle.current?.command(name)}>
            <Icon className="size-3.5" />
          </FileSurfaceAction>
        ))}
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
          <TextFieldSpeechControls speech={{ ...speech, ownerKey, shortcutLabel: null }} />
          <FileSurfaceAction
            label={gt`Document chat`}
            pressed={chat === "open"}
            onPress={() => setChat(chat === "open" ? "hidden" : "open")}
          >
            <MessageCircleIcon className="size-3.5" />
          </FileSurfaceAction>
        </div>
      </div>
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
        environmentId={environmentId}
        documentKey={ownerKey}
        onQuote={(passage, comment, action) => {
          const parts = [quotePassage(relativePath, passage.markdown)];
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
      {requests.length > 0 ? (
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
          selected={selected}
          rewriteBlocked={rewriting === "review"}
          onRewritingChange={(active) => setRewriting(active ? "chat" : null)}
        />
      ) : null}
    </div>
  );
}
