import { ChatTools } from "./ChatTools";
import { readFileAsDataUrl } from "~/lib/imageCompression";
import { toastManager } from "../ui/toast";
import { use, memo, useRef, useState, type ReactNode, type KeyboardEvent, type Ref } from "react";
import { flushSync } from "react-dom";
import { useGT } from "gt-react";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ImageIcon,
  MessageSquarePlusIcon,
  Columns2Icon,
  PencilIcon,
  TextIcon,
  XIcon,
} from "lucide-react";
import { cn, randomUUID } from "~/lib/utils";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import {
  type ExpandedImageItem,
  type ExpandedImagePreview,
  ImageOriginContext,
} from "./ExpandedImagePreview";
import { resolveExternalWebLinkHost } from "./externalLinkContextMenu";
import { useAssetUrlRefresh, useAssetUrlState } from "../../assets/assetUrls";
import { OpenMediaLink } from "../media/OpenMediaLink";
import { MediaActions, type MediaActionSource, useMediaActions } from "../media/MediaActions";
import { type AttachPreviewFile, pngFromImageBlob } from "../media/mediaContent";
import { MediaVideoPlayer } from "../media/MediaVideoPlayer";
import { isContextMenuOpen } from "../../contextMenuFallback";
import {
  SnapShotAccessibilityData,
  SnapShotCopyButton,
  SnapShotContentsButton,
  snapShotAccessibilityDetails,
} from "./SnapShotAttachmentDetails";
import { ZoomableImage, type ZoomableImageHandle } from "./ZoomableImage";
import {
  type EditedImage,
  ImageAnnotationOverlay,
  type ImageAnnotationStatus,
  type ImageAttachTarget,
} from "./ImageAnnotationOverlay";
import { composerFloatingLayerProps } from "./composerEventScope";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { expandedImageKey } from "./ExpandedImagePreview";
import { registerChatOverlay } from "./threadOverlayRetention";
import { mediaReferenceFileName } from "@t3tools/client-runtime/media-reference";
import { imageAnnotationPayload } from "@t3tools/client-runtime/preview-annotation-context";
import { mediaMimeType, mediaMimeTypeFromExtension } from "@t3tools/shared/mediaPreview";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { useOwnerWindow } from "../../lib/ownerWindow";

interface ExpandedImageDialogProps {
  preview: ExpandedImagePreview;
  onClose: () => void;
  onAttachFile?: AttachPreviewFile | undefined;
}

// The React Compiler rejects reading other props off an object whose ref it has seen used.
function DrawOnImageButton({
  ref,
  disabled,
  onClick,
}: {
  readonly disabled: boolean;
  readonly onClick: () => void;
  readonly ref: Ref<HTMLButtonElement>;
}) {
  const gt = useGT();
  return (
    <SharedTooltipTrigger
      render={
        <Button
          ref={ref}
          aria-label={gt`Draw on image`}
          disabled={disabled}
          onClick={onClick}
          size="icon"
          variant="media-action"
        />
      }
      label={gt`Draw on image`}
    >
      <PencilIcon aria-hidden="true" />
    </SharedTooltipTrigger>
  );
}

// Enough for small labels in a diagram to stay readable once it is a bitmap.
const VECTOR_ANNOTATION_MIN_EDGE = 2_000;

/** Actions on media that is not in the draft yet; each one reads its bytes first. */
function ShownMediaActions(props: {
  readonly source: MediaActionSource;
  readonly disabled: boolean;
  readonly drawDisabled: boolean;
  readonly drawButtonRef: Ref<HTMLButtonElement>;
  readonly onAttach: AttachPreviewFile | undefined;
  /** Starts drawing on a copy that joins the draft. */
  readonly onAnnotate: ((image: File) => void) | undefined;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const { readAttachmentFile, canReadMedia } = useMediaActions(props.source);
  const [reading, setReading] = useState(false);
  const disabled = props.disabled || !canReadMedia || reading;
  const label = gt`Add to chat`;
  const { onAttach, onAnnotate, drawDisabled, drawButtonRef } = props;
  const tools = use(ChatTools);
  const mounted = useRef<HTMLSpanElement>(null);
  const withFile = async <T,>(read: (file: File) => Promise<T>, onRead: (value: T) => void) => {
    if (disabled) return;
    setReading(true);
    const value = await readAttachmentFile()
      .then(read)
      .catch(() => null);
    setReading(false);
    if (!mounted.current?.isConnected) return;
    if (value === null) {
      toastManager.add({ type: "error", title: gt`The attachment is unavailable.` });
      return;
    }
    onRead(value);
  };
  return (
    <span ref={mounted} className="contents">
      {tools?.sketch && props.source.kind === "image" ? (
        <SharedTooltipTrigger
          label={gt`Compare with another image…`}
          render={
            <Button
              type="button"
              aria-label={gt`Compare with another image…`}
              disabled={disabled}
              onClick={() =>
                void withFile(readFileAsDataUrl, (image) => {
                  props.onClose();
                  tools.sketch?.(image);
                })
              }
              size="icon"
              variant="media-action"
            />
          }
        >
          <Columns2Icon aria-hidden="true" />
        </SharedTooltipTrigger>
      ) : null}
      {onAttach ? (
        <SharedTooltipTrigger
          render={
            <Button
              type="button"
              aria-label={label}
              aria-disabled={disabled}
              onClick={() => {
                if (disabled) return;
                setReading(true);
                void onAttach(readAttachmentFile).finally(() => setReading(false));
              }}
              size="icon"
              variant="media-action"
            />
          }
          label={label}
        >
          <MessageSquarePlusIcon aria-hidden="true" />
        </SharedTooltipTrigger>
      ) : null}
      {onAnnotate ? (
        <DrawOnImageButton
          ref={drawButtonRef}
          disabled={disabled || drawDisabled}
          onClick={() => void withFile(drawableImage, onAnnotate)}
        />
      ) : null}
    </span>
  );
}

/** A canvas can only read a vector once it is a bitmap. */
async function drawableImage(file: File): Promise<File> {
  if (file.type !== "image/svg+xml") return file;
  const png = await pngFromImageBlob(file, VECTOR_ANNOTATION_MIN_EDGE);
  return new File([png], file.name, { type: png.type });
}

const EXPANDED_MEDIA_STATE_CLASS_NAME =
  "flex aspect-auto h-48 min-h-0 w-[min(var(--media-width),32rem)] flex-col items-center justify-center gap-3 rounded-lg border border-border/70 bg-black p-6 text-center text-sm text-white shadow-2xl";

function ExpandedMediaFailure({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className={EXPANDED_MEDIA_STATE_CLASS_NAME}>
      {children}
    </div>
  );
}

function itemMimeType(item: ExpandedImageItem): string | undefined {
  if (item.mimeType) return item.mimeType;
  const reference = item.actionsSource?.reference;
  const fileName = reference && mediaReferenceFileName(reference);
  if (fileName) {
    return mediaMimeTypeFromExtension(fileName.slice(fileName.lastIndexOf("."))) ?? undefined;
  }
  return mediaMimeType(item.src ?? "") ?? undefined;
}

function ExpandedVideo({ item }: { readonly item: ExpandedImageItem }) {
  const asset = item.actionsSource?.asset;
  const assetUrl = useAssetUrlState(asset?.environmentId ?? null, asset?.resource ?? null);
  const refreshAssetUrl = useAssetUrlRefresh(asset?.environmentId ?? null, asset?.resource ?? null);
  const src = asset
    ? assetUrl._tag === "Success"
      ? assetUrl.url + (item.srcFragment ?? "")
      : null
    : item.src;
  return (
    <MediaVideoPlayer
      src={src}
      label={item.name}
      sourceFailed={assetUrl._tag === "Failure"}
      originalUrl={item.originalUrl}
      preload="metadata"
      autoPlay={item.autoPlay ?? true}
      className="block max-h-[var(--media-height)] max-w-[var(--media-width)] text-center"
      videoClassName="aspect-auto max-h-[var(--media-height)] w-auto max-w-[var(--media-width)] rounded-lg border border-border/70 shadow-2xl"
      stateClassName={EXPANDED_MEDIA_STATE_CLASS_NAME}
      onRetry={asset ? refreshAssetUrl : undefined}
    />
  );
}

export const ExpandedImageDialog = memo(function ExpandedImageDialog({
  preview,
  onClose,
  onAttachFile,
}: ExpandedImageDialogProps) {
  const gt = useGT();
  const [imageOffset, setImageOffset] = useState(0);
  const [failedImageSrc, setFailedImageSrc] = useState<string | null>(null);
  const [accessibilityDetailsSrc, setAccessibilityDetailsSrc] = useState<string | null>(null);
  const zoomableImageRef = useRef<ZoomableImageHandle>(null);
  // Drawing happens in place over the current image, so the preview around it never moves.
  const [editing, setEditing] = useState(false);
  // A shown image is read before drawing starts, so a failed read cannot lose the drawing.
  const [annotatedFile, setAnnotatedFile] = useState<File | null>(null);
  const attachAnnotation = use(ChatTools)?.attachAnnotation;
  const imageOrigin = use(ImageOriginContext);
  const [editStatus, setEditStatus] = useState<ImageAnnotationStatus>({
    dirty: false,
    saving: false,
  });
  // A saved edit replaces the draft's bytes; show them here without reopening the preview.
  const [editedImages, setEditedImages] = useState<Readonly<Record<number, EditedImage>>>({});
  const editButtonRef = useRef<HTMLButtonElement>(null);
  const ownerWindow = useOwnerWindow();
  const [returnFocus] = useState(() => {
    const target = ownerWindow.document.activeElement as HTMLElement | null;
    return { target, focusVisible: target?.matches(":focus-visible") ?? false };
  });
  // The host unmounts the dialog outright, so Base UI never runs finalFocus. Without
  // this, focus stays on the removed dialog, and the composer that owned the opener
  // reads that as a blur and rests. Preserve mouse focus when Escape closes it.
  const close = () => {
    flushSync(onClose);
    const { target, focusVisible } = returnFocus;
    if (target?.isConnected) target.focus({ preventScroll: true, focusVisible });
  };
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  // Only a press that starts and ends on the empty area closes; a drag across it does not.
  const emptyAreaPressRef = useRef(false);
  const imageCount = preview.images.length;
  const index =
    imageCount > 0 ? (((preview.index + imageOffset) % imageCount) + imageCount) % imageCount : 0;
  const previewItem = preview.images[index];
  const editedImage = editedImages[index];
  const item =
    previewItem && editedImage
      ? {
          ...previewItem,
          src: editedImage.src,
          name: editedImage.file.name,
          mimeType: editedImage.file.type,
          ...(previewItem.edit
            ? {
                edit: {
                  ...previewItem.edit,
                  file: editedImage.file,
                  name: editedImage.file.name,
                  mimeType: editedImage.file.type,
                },
              }
            : {}),
        }
      : previewItem;
  const source: MediaActionSource = item?.actionsSource ?? {
    kind: item?.type === "video" ? "video" : "image",
    name: item?.name ?? gt`Media`,
    src: item?.src ?? null,
  };
  const openFile = source.onOpenFile;
  const actionsSource: MediaActionSource = openFile
    ? {
        ...source,
        onOpenFile: () => {
          openFile();
          close();
        },
      }
    : source;

  const exitEdit = () => {
    // Commit the exit before focusing so the hidden header and its draw button show again.
    flushSync(() => {
      setEditing(false);
      setAnnotatedFile(null);
      setEditStatus({ dirty: false, saving: false });
    });
    editButtonRef.current?.focus({ preventScroll: true });
  };
  const cancelEdit = () => {
    if (!editStatus.saving) exitEdit();
  };

  const navigateImage = (direction: -1 | 1) => {
    if (editing) {
      if (editStatus.dirty) return;
      exitEdit();
    }
    setImageOffset((current) => current + direction);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.defaultPrevented || isContextMenuOpen() || event.target instanceof HTMLVideoElement)
      return;
    if (!editing && zoomableImageRef.current?.pan(event.key)) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (imageCount <= 1) return;
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      event.stopPropagation();
      navigateImage(-1);
      return;
    }
    if (event.key !== "ArrowRight") return;
    event.preventDefault();
    event.stopPropagation();
    navigateImage(1);
  };

  if (!item) return null;
  const isVideo = item.type === "video";
  const annotates = !isVideo && !item.edit && attachAnnotation !== undefined;
  const attachTarget: ImageAttachTarget | undefined =
    annotates && annotatedFile
      ? {
          file: annotatedFile,
          name: item.name,
          mimeType: annotatedFile.type,
          attach: ({ file, comment, marks }) =>
            attachAnnotation(
              imageAnnotationPayload({
                id: randomUUID(),
                createdAt: new Date().toISOString(),
                image: { name: item.name, reference: source.reference, origin: imageOrigin },
                comment,
                marks,
              }),
              file,
            ),
        }
      : undefined;
  const editTarget = editing && !isVideo ? (item.edit ?? attachTarget) : undefined;
  const imageUnavailable = item.src === null || failedImageSrc === item.src;
  const openOriginalLink =
    item.originalUrl && resolveExternalWebLinkHost(item.originalUrl) !== null ? (
      <OpenMediaLink originalUrl={item.originalUrl} />
    ) : null;
  const accessibilityDetails = item.source ? snapShotAccessibilityDetails(item.source) : undefined;
  const showingAccessibilityDetails =
    Boolean(accessibilityDetails) && accessibilityDetailsSrc === item.src;
  const contentsLabel = showingAccessibilityDetails
    ? gt`Show screenshot`
    : accessibilityDetails?.format === "json"
      ? gt`Show accessibility JSON`
      : gt`Show extracted text`;

  return (
    <Dialog
      open
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Escape belongs to an open context menu first.
        if (eventDetails.reason === "escape-key" && isContextMenuOpen()) {
          eventDetails.cancel();
          return;
        }
        // While drawing, Escape cancels the drawing and nothing else closes the preview.
        if (editing) {
          eventDetails.cancel();
          if (eventDetails.reason === "escape-key") cancelEdit();
          return;
        }
        close();
      }}
    >
      <DialogPopup
        {...composerFloatingLayerProps}
        variant="media"
        mediaControlsPlacement="inside"
        showCloseButton={false}
        bottomStickOnMobile={false}
        className="row-start-1 h-full max-h-[92vh] w-[92vw] max-w-[92vw] items-center justify-center overflow-visible [--media-width:92vw] [--media-height:min(calc((100vh-var(--native-titlebar-height,0px))*0.86),calc(100vh-var(--native-titlebar-height,0px)-160px))] sm:[--media-width:calc(92vw-96px)]"
        onKeyDown={onKeyDown}
        initialFocus={closeButtonRef}
        finalFocus={() => returnFocus.target}
        onPointerDown={(event) => {
          emptyAreaPressRef.current = event.target === event.currentTarget;
        }}
        // A press released on the image still clicks the popup, their common ancestor.
        onPointerUp={(event) => {
          if (event.target !== event.currentTarget) emptyAreaPressRef.current = false;
        }}
        onClick={(event) => {
          if (emptyAreaPressRef.current && event.target === event.currentTarget && !editing)
            close();
          emptyAreaPressRef.current = false;
        }}
      >
        <DialogTitle className="sr-only">
          {isVideo ? gt`Expanded video preview` : gt`Expanded image preview`}
        </DialogTitle>
        {editing && (
          <div className="absolute end-0 top-0 z-20">
            <Button
              type="button"
              size="icon"
              variant="media-action"
              onClick={cancelEdit}
              aria-label={gt`Cancel drawing`}
            >
              <XIcon aria-hidden="true" />
            </Button>
          </div>
        )}
        {imageCount > 1 && (
          <Button
            type="button"
            size="icon"
            variant="media-navigation"
            className="left-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            aria-label={gt`Previous media`}
            disabled={editing && editStatus.dirty}
            onClick={() => navigateImage(-1)}
          >
            <ChevronLeftIcon className="size-5" />
          </Button>
        )}
        <MediaActions source={actionsSource} showTooltip={false}>
          <div className="relative isolate z-10 flex max-h-full max-w-[var(--media-width)] flex-col items-center">
            <div
              className={cn(
                "mb-2 flex w-full min-w-[min(14rem,var(--media-width))] items-center gap-2 contain-inline-size",
                editing && "invisible",
              )}
            >
              <span
                dir="auto"
                className="mr-auto truncate text-sm font-medium text-white/90"
                aria-live="polite"
                aria-atomic="true"
              >
                {item.name}
                {imageCount > 1 ? ` (${index + 1}/${imageCount})` : ""}
              </span>
              {accessibilityDetails && item.source ? (
                <SharedTooltipTrigger
                  render={
                    <Button
                      aria-label={contentsLabel}
                      aria-pressed={showingAccessibilityDetails}
                      onClick={() =>
                        setAccessibilityDetailsSrc(showingAccessibilityDetails ? null : item.src)
                      }
                      size="icon"
                      variant="media-action"
                    />
                  }
                  label={contentsLabel}
                >
                  {showingAccessibilityDetails ? (
                    <ImageIcon aria-hidden="true" />
                  ) : (
                    <TextIcon aria-hidden="true" />
                  )}
                </SharedTooltipTrigger>
              ) : item.source ? (
                <SnapShotContentsButton source={item.source} expanded />
              ) : null}
              {item.onCopySnapshot && <SnapShotCopyButton onCopy={item.onCopySnapshot} expanded />}
              {onAttachFile || item.edit || annotates ? (
                <ShownMediaActions
                  key={index}
                  onClose={close}
                  source={actionsSource}
                  disabled={
                    (item.src === null && actionsSource.asset === undefined) ||
                    (!isVideo && failedImageSrc === item.src)
                  }
                  drawDisabled={showingAccessibilityDetails || imageUnavailable}
                  drawButtonRef={editButtonRef}
                  onAttach={onAttachFile}
                  onAnnotate={
                    annotates
                      ? (image) => {
                          setAnnotatedFile(image);
                          setEditing(true);
                        }
                      : undefined
                  }
                />
              ) : null}
              {item.edit && !isVideo ? (
                <DrawOnImageButton
                  ref={editButtonRef}
                  disabled={showingAccessibilityDetails || imageUnavailable}
                  onClick={() => setEditing(true)}
                />
              ) : null}
              <Button
                type="button"
                ref={closeButtonRef}
                size="icon"
                variant="media-action"
                onClick={close}
                aria-label={isVideo ? gt`Close video preview` : gt`Close image preview`}
              >
                <XIcon aria-hidden="true" />
              </Button>
            </div>
            {item.type === "video" ? (
              <ExpandedVideo key={index} item={item} />
            ) : showingAccessibilityDetails ? (
              accessibilityDetails ? (
                <SnapShotAccessibilityData
                  details={accessibilityDetails}
                  className="h-[min(var(--media-height),40rem)] w-[min(var(--media-width),42rem)] transition-opacity duration-140 ease-out starting:opacity-0 rounded-lg border border-border/70 bg-background p-4 text-xs leading-5 shadow-2xl motion-reduce:transition-none"
                />
              ) : null
            ) : item.src === null || failedImageSrc === item.src ? (
              <ExpandedMediaFailure>
                <p>
                  {openOriginalLink
                    ? gt`This image could not be loaded.`
                    : gt`Image unavailable. The file may have been moved or deleted.`}
                </p>
                {openOriginalLink}
              </ExpandedMediaFailure>
            ) : (
              <ZoomableImage
                ref={zoomableImageRef}
                key={`${index}:${item.src}`}
                src={item.src}
                name={item.name}
                mimeType={itemMimeType(item)}
                onError={() => {
                  setFailedImageSrc(item.src);
                  setEditing(false);
                  setEditStatus({ dirty: false, saving: false });
                }}
                overlay={
                  editTarget ? (
                    <ImageAnnotationOverlay
                      target={editTarget}
                      onStatusChange={setEditStatus}
                      onSaved={(edited) => {
                        if (edited) {
                          setEditedImages((current) => ({ ...current, [index]: edited }));
                        } else {
                          toastManager.add({ type: "success", title: gt`Added to chat draft` });
                        }
                        exitEdit();
                      }}
                      onExit={exitEdit}
                    />
                  ) : undefined
                }
              />
            )}
          </div>
        </MediaActions>
        {imageCount > 1 && (
          <Button
            type="button"
            size="icon"
            variant="media-navigation"
            className="right-0 top-auto bottom-0 translate-y-0 sm:top-1/2 sm:bottom-auto sm:-translate-y-1/2"
            aria-label={gt`Next media`}
            disabled={editing && editStatus.dirty}
            onClick={() => navigateImage(1)}
          >
            <ChevronRightIcon className="size-5" />
          </Button>
        )}
      </DialogPopup>
    </Dialog>
  );
});

// Keep preview state outside ChatView to isolate dialog renders.
type ExpandedImagePreviewState = {
  readonly threadKey: string;
  readonly preview: ExpandedImagePreview;
  readonly fromTimeline: boolean;
} | null;

const expandedImagePreviewAtom = Atom.make<ExpandedImagePreviewState>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("chat:expanded-image-preview"),
);

function ownedSrc(state: ExpandedImagePreviewState): string | null {
  const item = state?.preview.images[state.preview.index];
  return item?.ownsSrc === true ? item.src : null;
}

// The preview owns a blob URL made for it, so whatever replaces it releases that URL.
function setExpandedImagePreview(next: ExpandedImagePreviewState): void {
  const previous = ownedSrc(appAtomRegistry.get(expandedImagePreviewAtom));
  appAtomRegistry.set(expandedImagePreviewAtom, next);
  if (previous !== null && previous !== ownedSrc(next)) URL.revokeObjectURL(previous);
}

export function openExpandedImagePreview(
  threadKey: string,
  preview: ExpandedImagePreview,
  fromTimeline = false,
): void {
  setExpandedImagePreview({ threadKey, preview, fromTimeline });
}

function closeExpandedImagePreview(): void {
  setExpandedImagePreview(null);
}

// Leaving the thread's route (or the chat view) drops its preview.
registerChatOverlay((shown) => {
  const current = appAtomRegistry.get(expandedImagePreviewAtom);
  if (current !== null && !shown(current.threadKey)) closeExpandedImagePreview();
});

export function ExpandedImageDialogHost({
  threadKey,
  onAttachFile,
}: {
  readonly threadKey: string;
  readonly onAttachFile?: AttachPreviewFile | undefined;
}) {
  const state = useAtomValue(expandedImagePreviewAtom);
  if (state?.threadKey !== threadKey) return null;
  const { preview, fromTimeline } = state;
  return (
    <ExpandedImageDialog
      key={expandedImageKey(preview)}
      preview={preview}
      onClose={closeExpandedImagePreview}
      onAttachFile={fromTimeline ? onAttachFile : undefined}
    />
  );
}
