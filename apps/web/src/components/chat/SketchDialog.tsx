import { part, plural, T, useGT } from "gt-react";
import {
  ArrowLeftRightIcon,
  ClipboardPasteIcon,
  Columns2Icon,
  MoveUpRightIcon,
  PaperclipIcon,
  PencilIcon,
  Redo2Icon,
  SquareIcon,
  Trash2Icon,
  Undo2Icon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState, type ChangeEvent } from "react";

import { isElementOfAnyWindow, useOwnerWindow } from "~/lib/ownerWindow";
import { cn, isMacPlatform } from "~/lib/utils";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Separator } from "../ui/separator";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { Spinner } from "../ui/spinner";
import { ToggleGroup, ToggleGroupItem } from "../ui/toggle-group";
import { composerFloatingLayerProps } from "./composerEventScope";
import {
  computeCanvasSize,
  exportSketchToPng,
  extractImageFileFromDataTransfer,
  loadSketchImageFromFile,
  loadSketchImageFromUrl,
  resolveExportBackgroundColor,
  resolvePasteTargetSlot,
  revokeSketchImage,
  SKETCH_COLORS,
  type CompareSlot,
  type LoadedSketchImage,
  type SketchMark,
  type SketchMarkDraft,
  type SketchMode,
  type SketchSize,
  type SketchTool,
  type StrokeWidthPreset,
} from "./SketchModel";
import { SketchStage } from "./SketchStage";

export interface SketchDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialImage?: string | undefined;
  readonly initialMode?: SketchMode | undefined;
  readonly onAttach: (file: File) => void | Promise<void>;
}

const TOOL_SHORTCUTS: Readonly<Record<string, SketchTool>> = {
  p: "pen",
  d: "pen",
  a: "arrow",
  b: "box",
  r: "box",
};

const STROKE_PRESET_DOT_CLASSES: Readonly<Record<StrokeWidthPreset, string>> = {
  thin: "size-1.5",
  medium: "size-2.5",
  bold: "size-3.5",
};

export function SketchDialog({
  open,
  onOpenChange,
  initialImage,
  initialMode,
  onAttach,
}: SketchDialogProps) {
  const [session, setSession] = useState(() => ({ open, id: 0 }));
  if (session.open !== open) {
    setSession(open ? { open, id: session.id + 1 } : { ...session, open });
  }
  const [attaching, setAttaching] = useState(false);

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && attaching) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogPopup
        {...composerFloatingLayerProps}
        className="max-h-[92dvh] max-w-5xl overflow-hidden"
        showCloseButton={!attaching}
      >
        <SketchDialogBody
          key={`${session.id}:${initialImage ?? ""}`}
          initialImage={initialImage}
          initialMode={initialMode}
          attaching={attaching}
          onAttachingChange={setAttaching}
          onAttach={onAttach}
          onClose={() => onOpenChange(false)}
        />
      </DialogPopup>
    </Dialog>
  );
}

function SketchDialogBody({
  initialImage,
  initialMode = "sketch",
  attaching,
  onAttachingChange,
  onAttach,
  onClose,
}: {
  readonly initialImage?: string | undefined;
  readonly initialMode?: SketchMode | undefined;
  readonly attaching: boolean;
  readonly onAttachingChange: (attaching: boolean) => void;
  readonly onAttach: (file: File) => void | Promise<void>;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const ownerDocument = useOwnerWindow().document;
  const isMac = isMacPlatform(navigator.platform);
  const pasteShortcut = isMac ? "⌘V" : "Ctrl+V";
  const undoShortcut = isMac ? "⌘Z" : "Ctrl+Z";
  const redoShortcut = isMac ? "⇧⌘Z" : "Ctrl+Shift+Z";

  const [mode, setMode] = useState<SketchMode>(initialMode);
  const [beforeImage, setBeforeImage] = useState<LoadedSketchImage | null>(null);
  const [afterImage, setAfterImage] = useState<LoadedSketchImage | null>(null);
  const [preferredCompareSlot, setPreferredCompareSlot] = useState<CompareSlot>("after");
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [tool, setTool] = useState<SketchTool>("pen");
  const [color, setColor] = useState<string>(SKETCH_COLORS[0]);
  const [strokePreset, setStrokePreset] = useState<StrokeWidthPreset>("medium");
  const [marks, setMarks] = useState<ReadonlyArray<SketchMark>>([]);
  const [undoStack, setUndoStack] = useState<ReadonlyArray<ReadonlyArray<SketchMark>>>([]);
  const [redoStack, setRedoStack] = useState<ReadonlyArray<ReadonlyArray<SketchMark>>>([]);
  const [lockedCanvasSize, setLockedCanvasSize] = useState<SketchSize | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const surfaceRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const uploadTargetSlotRef = useRef<CompareSlot>("before");
  const nextMarkIdRef = useRef(0);
  const imagesRef = useRef<{ before: LoadedSketchImage | null; after: LoadedSketchImage | null }>({
    before: null,
    after: null,
  });

  const naturalCanvasSize = computeCanvasSize(mode, beforeImage, afterImage);
  const canvasSize = marks.length > 0 && lockedCanvasSize ? lockedCanvasSize : naturalCanvasSize;

  const setSlotImage = (slot: CompareSlot, next: LoadedSketchImage | null) => {
    const previous = slot === "before" ? imagesRef.current.before : imagesRef.current.after;
    if (previous && previous !== next) revokeSketchImage(previous);
    if (slot === "before") {
      imagesRef.current.before = next;
      setBeforeImage(next);
    } else {
      imagesRef.current.after = next;
      setAfterImage(next);
    }
  };

  const applyInitialImage = useEffectEvent((loaded: LoadedSketchImage) => {
    setSlotImage("before", loaded);
    setError(null);
  });

  const failInitialImage = useEffectEvent(() => {
    setError(gt`The initial image could not be loaded. Paste or upload another image.`);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads the caller-provided initial image data URL and revokes created object URLs on unmount
  useEffect(() => {
    let disposed = false;
    if (initialImage) {
      void loadSketchImageFromUrl(initialImage, "screenshot.png", false)
        .then((loaded) => {
          if (disposed) {
            revokeSketchImage(loaded);
            return;
          }
          applyInitialImage(loaded);
        })
        .catch(() => {
          if (!disposed) failInitialImage();
        });
    }
    return () => {
      disposed = true;
      revokeSketchImage(imagesRef.current.before);
      revokeSketchImage(imagesRef.current.after);
      imagesRef.current = { before: null, after: null };
    };
  }, [initialImage]);

  const loadFileIntoSlot = async (file: File, explicitSlot?: CompareSlot) => {
    const targetSlot =
      explicitSlot ??
      resolvePasteTargetSlot(mode, Boolean(beforeImage), Boolean(afterImage), preferredCompareSlot);
    const loaded = await loadSketchImageFromFile(file).catch(() => null);
    if (!loaded) {
      setError(gt`Could not decode that image. Try a PNG, JPEG, or WebP screenshot.`);
      return;
    }
    setSlotImage(targetSlot, loaded);
    if (mode === "compare") {
      setPreferredCompareSlot(targetSlot === "before" ? "after" : "before");
      setStatusMessage(
        targetSlot === "before"
          ? gt`Loaded Before image (${{ name: loaded.name }}).`
          : gt`Loaded After image (${{ name: loaded.name }}).`,
      );
    } else {
      setStatusMessage(gt`Loaded screenshot (${{ name: loaded.name }}).`);
    }
    setError(null);
  };

  const commitMark = (draft: SketchMarkDraft) => {
    nextMarkIdRef.current += 1;
    const nextMark: SketchMark = { ...draft, id: nextMarkIdRef.current };
    if (marks.length === 0) setLockedCanvasSize(canvasSize);
    setUndoStack((current) => [...current, marks]);
    setRedoStack([]);
    setMarks((current) => [...current, nextMark]);
    setError(null);
  };

  const undo = () => {
    if (attaching) return;
    const previous = undoStack.at(-1);
    if (!previous) return;
    setUndoStack((current) => current.slice(0, -1));
    setRedoStack((current) => [...current, marks]);
    setMarks(previous);
    if (previous.length === 0) setLockedCanvasSize(null);
    setStatusMessage(gt`Undid last change.`);
  };

  const redo = () => {
    if (attaching) return;
    const next = redoStack.at(-1);
    if (!next) return;
    setRedoStack((current) => current.slice(0, -1));
    setUndoStack((current) => [...current, marks]);
    setMarks(next);
    if (next.length === 0) setLockedCanvasSize(null);
    setStatusMessage(gt`Redid change.`);
  };

  const clearMarks = () => {
    if (attaching || marks.length === 0) return;
    setUndoStack((current) => [...current, marks]);
    setRedoStack([]);
    setMarks([]);
    setLockedCanvasSize(null);
    setStatusMessage(gt`Cleared all annotations.`);
  };

  const swapCompareImages = () => {
    const currentBefore = imagesRef.current.before;
    const currentAfter = imagesRef.current.after;
    imagesRef.current = { before: currentAfter, after: currentBefore };
    setBeforeImage(currentAfter);
    setAfterImage(currentBefore);
    setStatusMessage(gt`Swapped Before and After images.`);
  };

  const openFilePicker = (slot: CompareSlot) => {
    uploadTargetSlotRef.current = slot;
    fileInputRef.current?.click();
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file) return;
    void loadFileIntoSlot(file, uploadTargetSlotRef.current);
  };

  const pasteFromClipboardButton = async () => {
    if (attaching) return;
    const clipboard = navigator.clipboard;
    if (!clipboard?.read) {
      setError(
        gt`Direct clipboard read is unavailable here. Press ${{ shortcut: pasteShortcut }} to paste an image.`,
      );
      return;
    }
    const items = await clipboard.read().catch(() => null);
    if (!items) {
      setError(
        gt`Clipboard permission was denied. Press ${{ shortcut: pasteShortcut }} to paste an image directly.`,
      );
      return;
    }
    for (const item of items) {
      const imageType = item.types.find((type) => type.startsWith("image/"));
      if (!imageType) continue;
      const blob = await item.getType(imageType).catch(() => null);
      if (!blob) continue;
      const extension = imageType.split("/")[1]?.split(";")[0] || "png";
      const file = new File([blob], `pasted-image.${extension}`, { type: imageType });
      await loadFileIntoSlot(file);
      return;
    }
    setError(gt`No image found on the clipboard.`);
  };

  const canAttach =
    !attaching &&
    (marks.length > 0 || Boolean(beforeImage) || (mode === "compare" && Boolean(afterImage)));

  const handleAttach = async () => {
    if (!canAttach) return;
    onAttachingChange(true);
    setError(null);
    const backgroundColor = resolveExportBackgroundColor(surfaceRef.current, ownerDocument);
    const file = await exportSketchToPng({
      size: canvasSize,
      mode,
      before: beforeImage,
      after: afterImage,
      splitRatio,
      marks,
      backgroundColor,
      labels: {
        before: gt({ context: "before/after comparison label" })`Before`,
        after: gt({ context: "before/after comparison label" })`After`,
      },
    }).catch(() => null);
    if (!file) {
      onAttachingChange(false);
      setError(gt`Could not export the annotated PNG. Try again.`);
      return;
    }
    const attached = await Promise.resolve(onAttach(file)).then(
      () => true,
      () => false,
    );
    onAttachingChange(false);
    if (!attached) {
      setError(gt`Could not attach the exported image to the composer. Try again.`);
      return;
    }
    onClose();
  };

  const onDocumentPaste = useEffectEvent((event: ClipboardEvent) => {
    if (attaching || event.defaultPrevented) return;
    const imageFile = extractImageFileFromDataTransfer(event.clipboardData);
    if (!imageFile) return;
    event.preventDefault();
    void loadFileIntoSlot(imageFile);
  });

  const onDocumentKeyDown = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing || event.keyCode === 229 || attaching) return;
    const targetTag = isElementOfAnyWindow(event.target) ? event.target.tagName : null;
    if (targetTag === "INPUT" || targetTag === "TEXTAREA" || targetTag === "SELECT") return;
    const mod = isMac ? event.metaKey : event.ctrlKey;
    const otherMod = isMac ? event.ctrlKey : event.metaKey;
    const key = event.key.toLowerCase();

    if (mod && !otherMod && !event.altKey) {
      if (key === "z" && !event.shiftKey) {
        event.preventDefault();
        undo();
        return;
      }
      if ((key === "z" && event.shiftKey) || (!isMac && key === "y" && !event.shiftKey)) {
        event.preventDefault();
        redo();
        return;
      }
      if (event.key === "Enter" && canAttach) {
        event.preventDefault();
        void handleAttach();
        return;
      }
    }

    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (Object.hasOwn(TOOL_SHORTCUTS, key)) {
      event.preventDefault();
      setTool(TOOL_SHORTCUTS[key]!);
      return;
    }
    if (key === "c") {
      event.preventDefault();
      setMode((current) => (current === "sketch" ? "compare" : "sketch"));
    }
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to clipboard paste and drawing shortcuts on the owning window while the dialog is mounted
  useEffect(() => {
    const pasteHandler = (event: ClipboardEvent) => onDocumentPaste(event);
    const keyHandler = (event: globalThis.KeyboardEvent) => onDocumentKeyDown(event);
    ownerDocument.addEventListener("paste", pasteHandler);
    ownerDocument.addEventListener("keydown", keyHandler);
    return () => {
      ownerDocument.removeEventListener("paste", pasteHandler);
      ownerDocument.removeEventListener("keydown", keyHandler);
    };
  }, [ownerDocument]);

  const colorLabels: Readonly<Record<string, string>> = {
    "#ef4444": gt({ context: "stroke color" })`Red`,
    "#f59e0b": gt({ context: "stroke color" })`Amber`,
    "#22c55e": gt({ context: "stroke color" })`Green`,
    "#3b82f6": gt({ context: "stroke color" })`Blue`,
    "#ffffff": gt({ context: "stroke color" })`White`,
    "#18181b": gt({ context: "stroke color" })`Black`,
  };

  const strokePresetLabels: Readonly<Record<StrokeWidthPreset, string>> = {
    thin: gt({ context: "stroke thickness" })`Thin stroke`,
    medium: gt({ context: "stroke thickness" })`Medium stroke`,
    bold: gt({ context: "stroke thickness" })`Bold stroke`,
  };

  const nextPasteSlot = resolvePasteTargetSlot(
    mode,
    Boolean(beforeImage),
    Boolean(afterImage),
    preferredCompareSlot,
  );
  const dropTargetLabel =
    mode === "compare"
      ? gt`Drop on left for Before or right for After`
      : gt`Drop image to annotate`;
  const splitPercent = Math.round(splitRatio * 100);
  const markCount = marks.length;

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <DialogHeader>
        <div className="flex flex-wrap items-center justify-between gap-3 pe-8">
          <div className="min-w-0">
            <DialogTitle>
              <T>Sketch &amp; screenshot review</T>
            </DialogTitle>
            <DialogDescription className="sr-only">
              <T>
                Annotate a screenshot, sketch freely, or compare before and after images with a
                draggable divider, then attach the result as a PNG.
              </T>
            </DialogDescription>
          </div>
          <ToggleGroup
            variant="segmented"
            aria-label={gt`Canvas mode`}
            value={[mode]}
            onValueChange={(values) => {
              const next = values[0];
              if (next === "sketch" || next === "compare") setMode(next);
            }}
          >
            <ToggleGroupItem value="sketch">
              <PencilIcon aria-hidden="true" />
              <span>{gt({ context: "canvas mode" })`Sketch`}</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="compare">
              <Columns2Icon aria-hidden="true" />
              <span>{gt({ context: "canvas mode" })`Compare`}</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </DialogHeader>

      <div
        role="toolbar"
        aria-label={gt`Annotation tools`}
        className="flex flex-wrap items-center gap-1.5 border-y bg-muted/35 px-3 py-2 sm:px-4"
      >
        <ToggleGroup
          variant="segmented"
          aria-label={gt`Drawing tool`}
          value={[tool]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "pen" || next === "arrow" || next === "box") setTool(next);
          }}
        >
          <SharedTooltipTrigger
            label={gt`Freehand pen (P)`}
            render={
              <ToggleGroupItem value="pen" aria-label={gt`Freehand pen (P)`}>
                <PencilIcon aria-hidden="true" />
                <span className="max-sm:sr-only">{gt({ context: "drawing tool" })`Pen`}</span>
              </ToggleGroupItem>
            }
          />
          <SharedTooltipTrigger
            label={gt`Arrow (A)`}
            render={
              <ToggleGroupItem value="arrow" aria-label={gt`Arrow (A)`}>
                <MoveUpRightIcon aria-hidden="true" />
                <span className="max-sm:sr-only">{gt({ context: "drawing tool" })`Arrow`}</span>
              </ToggleGroupItem>
            }
          />
          <SharedTooltipTrigger
            label={gt`Box (B)`}
            render={
              <ToggleGroupItem value="box" aria-label={gt`Box (B)`}>
                <SquareIcon aria-hidden="true" />
                <span className="max-sm:sr-only">{gt({ context: "drawing tool" })`Box`}</span>
              </ToggleGroupItem>
            }
          />
        </ToggleGroup>

        <Separator orientation="vertical" className="mx-0.5 h-5 max-sm:hidden" />

        <div role="radiogroup" aria-label={gt`Stroke color`} className="flex items-center gap-0.5">
          {SKETCH_COLORS.map((swatch) => (
            <button
              key={swatch}
              type="button"
              role="radio"
              aria-checked={color === swatch}
              aria-label={colorLabels[swatch]}
              onClick={() => setColor(swatch)}
              className={cn(
                "flex size-7 items-center justify-center rounded-md outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                color === swatch &&
                  "bg-accent ring-1 ring-border forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2",
              )}
            >
              <span
                aria-hidden="true"
                className="size-4 rounded-full ring-1 ring-foreground/25 ring-inset forced-color-adjust-none"
                style={{ backgroundColor: swatch }}
              />
            </button>
          ))}
        </div>

        <Separator orientation="vertical" className="mx-0.5 h-5 max-sm:hidden" />

        <ToggleGroup
          variant="default"
          size="xs"
          aria-label={gt`Stroke width`}
          value={[strokePreset]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "thin" || next === "medium" || next === "bold") setStrokePreset(next);
          }}
        >
          {(["thin", "medium", "bold"] as const).map((preset) => (
            <SharedTooltipTrigger
              key={preset}
              label={strokePresetLabels[preset]}
              render={
                <ToggleGroupItem value={preset} aria-label={strokePresetLabels[preset]}>
                  <span
                    aria-hidden="true"
                    className={cn("rounded-full bg-current", STROKE_PRESET_DOT_CLASSES[preset])}
                  />
                </ToggleGroupItem>
              }
            />
          ))}
        </ToggleGroup>

        <Separator orientation="vertical" className="mx-0.5 h-5 max-sm:hidden" />

        <div className="flex items-center gap-1">
          <SharedTooltipTrigger
            label={gt`Undo (${{ shortcut: undoShortcut }})`}
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Undo`}
                disabled={undoStack.length === 0 || attaching}
                onClick={undo}
              >
                <Undo2Icon aria-hidden="true" />
              </Button>
            }
          />
          <SharedTooltipTrigger
            label={gt`Redo (${{ shortcut: redoShortcut }})`}
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Redo`}
                disabled={redoStack.length === 0 || attaching}
                onClick={redo}
              >
                <Redo2Icon aria-hidden="true" />
              </Button>
            }
          />
          <SharedTooltipTrigger
            label={gt`Clear marks`}
            render={
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={gt`Clear marks`}
                disabled={marks.length === 0 || attaching}
                onClick={clearMarks}
              >
                <Trash2Icon aria-hidden="true" />
              </Button>
            }
          />
        </div>

        <div className="ms-auto flex items-center gap-1">
          {mode === "sketch" && beforeImage ? (
            <SharedTooltipTrigger
              label={gt`Remove background image`}
              render={
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={gt`Remove background image`}
                  disabled={attaching}
                  onClick={() => setSlotImage("before", null)}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              }
            />
          ) : null}
          <SharedTooltipTrigger
            label={gt`Paste image from clipboard (${{ shortcut: pasteShortcut }})`}
            render={
              <Button
                variant="outline"
                size="xs"
                disabled={attaching}
                onClick={() => void pasteFromClipboardButton()}
              >
                <ClipboardPasteIcon aria-hidden="true" />
                <span>{gt({ context: "clipboard action" })`Paste`}</span>
              </Button>
            }
          />
          <SharedTooltipTrigger
            label={gt`Upload screenshot image`}
            render={
              <Button
                variant="outline"
                size="xs"
                disabled={attaching}
                onClick={() => openFilePicker(nextPasteSlot)}
              >
                <UploadIcon aria-hidden="true" />
                <span className="max-sm:sr-only">{gt({ context: "file action" })`Upload`}</span>
              </Button>
            }
          />
        </div>
      </div>

      {mode === "compare" ? (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-1.5 text-xs sm:px-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="inline-flex items-center gap-1 rounded-md border border-border bg-background/80 p-0.5">
              <button
                type="button"
                aria-pressed={nextPasteSlot === "before"}
                onClick={() => setPreferredCompareSlot("before")}
                className={cn(
                  "rounded px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                  nextPasteSlot === "before"
                    ? "bg-primary/12 text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {gt({ context: "before/after comparison label" })`Before`}
                {beforeImage ? ` · ${beforeImage.width}×${beforeImage.height}` : ""}
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Upload Before image`}
                disabled={attaching}
                onClick={() => openFilePicker("before")}
              >
                <UploadIcon aria-hidden="true" />
              </Button>
              {beforeImage ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Remove Before image`}
                  disabled={attaching}
                  onClick={() => setSlotImage("before", null)}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              ) : null}
            </div>

            <SharedTooltipTrigger
              label={gt`Swap Before and After`}
              render={
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Swap Before and After`}
                  disabled={(!beforeImage && !afterImage) || attaching}
                  onClick={swapCompareImages}
                >
                  <ArrowLeftRightIcon aria-hidden="true" />
                </Button>
              }
            />

            <div className="inline-flex items-center gap-1 rounded-md border border-border bg-background/80 p-0.5">
              <button
                type="button"
                aria-pressed={nextPasteSlot === "after"}
                onClick={() => setPreferredCompareSlot("after")}
                className={cn(
                  "rounded px-2 py-0.5 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring",
                  nextPasteSlot === "after"
                    ? "bg-primary/12 text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {gt({ context: "before/after comparison label" })`After`}
                {afterImage ? ` · ${afterImage.width}×${afterImage.height}` : ""}
              </button>
              <Button
                variant="ghost"
                size="icon-xs"
                aria-label={gt`Upload After image`}
                disabled={attaching}
                onClick={() => openFilePicker("after")}
              >
                <UploadIcon aria-hidden="true" />
              </Button>
              {afterImage ? (
                <Button
                  variant="ghost"
                  size="icon-xs"
                  aria-label={gt`Remove After image`}
                  disabled={attaching}
                  onClick={() => setSlotImage("after", null)}
                >
                  <XIcon aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          </div>

          <span className="tabular-nums text-muted-foreground">
            {gt`Split ${{ percent: splitPercent }}%`}
          </span>
        </div>
      ) : null}

      <SketchStage
        surfaceRef={surfaceRef}
        canvasSize={canvasSize}
        mode={mode}
        beforeImage={beforeImage}
        afterImage={afterImage}
        splitRatio={splitRatio}
        tool={tool}
        color={color}
        strokePreset={strokePreset}
        marks={marks}
        disabled={attaching}
        dropTargetLabel={dropTargetLabel}
        pasteShortcutLabel={pasteShortcut}
        onCommitMark={commitMark}
        onSplitRatioChange={setSplitRatio}
        onDropImageFile={(file, explicitSlot) => void loadFileIntoSlot(file, explicitSlot)}
        onRequestSlotUpload={openFilePicker}
      />

      {error ? (
        <div
          role="alert"
          className="border-t border-destructive/25 bg-destructive/8 px-4 py-2 text-xs text-destructive"
        >
          {error}
        </div>
      ) : null}

      <span className="sr-only" aria-live="polite" aria-atomic="true">
        {statusMessage ?? ""}
      </span>

      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="sr-only"
        aria-label={gt`Choose an image file`}
        onChange={handleFileInputChange}
      />

      <DialogFooter>
        <div className="me-auto flex min-w-0 items-center gap-2 text-xs text-muted-foreground max-sm:hidden">
          <span className="tabular-nums">
            {canvasSize.width} × {canvasSize.height}
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {gt`${plural({ count: markCount }, { "=0": "No marks", one: part`${{ count: markCount }} mark`, other: part`${{ count: markCount }} marks` })}`}
          </span>
          <span aria-hidden="true">·</span>
          <span>{gt`Hold Shift to constrain`}</span>
        </div>
        <Button variant="outline" size="sm" disabled={attaching} onClick={onClose}>
          <T>Cancel</T>
        </Button>
        <Button size="sm" disabled={!canAttach} onClick={() => void handleAttach()}>
          {attaching ? <Spinner size="sm" /> : <PaperclipIcon aria-hidden="true" />}
          <span>{attaching ? gt`Exporting…` : gt`Attach PNG`}</span>
        </Button>
      </DialogFooter>
    </div>
  );
}
