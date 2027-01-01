import {
  annotateRender,
  annotationComment,
  htmlRenderAnnotationActions,
  htmlRenderAnnotationText,
} from "@t3tools/client-runtime/html-render-citation";
import { ASSISTANT_CITATION_MAX_COMMENT_LENGTH } from "@t3tools/contracts/assistantCitations";
import type { HtmlRenderTool } from "@t3tools/shared/htmlRender";
import { useMessages } from "gt-react";
import {
  CheckIcon,
  MousePointer2Icon,
  PencilIcon,
  SquareDashedIcon,
  Undo2Icon,
  XIcon,
} from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

const icons = {
  draw: PencilIcon,
  select: MousePointer2Icon,
  region: SquareDashedIcon,
  undo: Undo2Icon,
  cancel: XIcon,
  attach: CheckIcon,
};

export function HtmlRenderAnnotation(props: {
  title: string;
  inline: boolean;
  tool: HtmlRenderTool | null;
  targets: string;
  locked: boolean;
  onAction: (action: HtmlRenderTool | "undo" | "cancel") => void;
  onAttach: (text: string, comment: string) => boolean;
}) {
  const m = useMessages();
  const [comment, setComment] = useState("");
  if (!props.tool) {
    return (
      <div
        className={
          props.inline
            ? "absolute end-10 top-2 opacity-0 transition-opacity focus-within:opacity-100 group-hover/html-render:opacity-100 pointer-coarse:opacity-100"
            : "absolute end-2 top-2"
        }
      >
        <SharedTooltipTrigger
          label={m(annotateRender)}
          render={
            <Button
              size="icon-xs"
              variant="glass"
              aria-label={m(annotateRender)}
              onClick={() => {
                setComment("");
                props.onAction("draw");
              }}
            />
          }
        >
          <PencilIcon className="size-3.5" />
        </SharedTooltipTrigger>
      </div>
    );
  }
  const attach = () => {
    if (
      props.targets &&
      props.onAttach(htmlRenderAnnotationText(props.title, props.targets), comment)
    )
      props.onAction("cancel");
  };
  return (
    <div className="pointer-events-none absolute inset-0 z-10 flex flex-col justify-end p-2">
      <div
        role="group"
        aria-label={m(annotateRender)}
        className="pointer-events-auto sticky bottom-2 flex max-w-full flex-wrap items-center justify-center gap-1 self-center rounded-xl border bg-popover p-1 text-popover-foreground shadow-lg"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            event.preventDefault();
            props.onAction("cancel");
          }
        }}
      >
        {htmlRenderAnnotationActions.map(({ id, label }) => {
          const Icon = icons[id];
          const name = m(label);
          const pressed =
            id === "draw" || id === "select" || id === "region" ? props.tool === id : undefined;
          if (id === "attach")
            return (
              <div key={id} className="flex min-w-0 flex-1 items-center gap-1">
                <div className="w-44 min-w-20">
                  <Input
                    size="compact"
                    value={comment}
                    onValueChange={setComment}
                    aria-label={m(annotationComment)}
                    placeholder={m(annotationComment)}
                    maxLength={ASSISTANT_CITATION_MAX_COMMENT_LENGTH}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.nativeEvent.isComposing) {
                        event.preventDefault();
                        attach();
                      }
                    }}
                  />
                </div>
                <Button
                  size="icon-sm"
                  aria-label={name}
                  title={name}
                  disabled={props.locked || !props.targets}
                  onClick={attach}
                >
                  <Icon />
                </Button>
              </div>
            );
          return (
            <SharedTooltipTrigger
              key={id}
              label={name}
              render={
                <Button
                  size="icon-sm"
                  variant={pressed ? "default" : "ghost"}
                  aria-pressed={pressed}
                  aria-label={name}
                  disabled={id === "undo" && !props.targets}
                  onClick={() => props.onAction(id)}
                />
              }
            >
              <Icon />
            </SharedTooltipTrigger>
          );
        })}
      </div>
    </div>
  );
}
