import { useGT } from "gt-react";
import { HashIcon } from "lucide-react";
import { useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "~/components/ui/popover";
import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";

/** Asks for a line of the Markdown file, numbered as in the source view and in links to it. */
export function GoToLineControl({
  lineCount,
  onGo,
  onDone,
}: {
  lineCount: number;
  onGo: (line: number) => void;
  /** Takes the focus back after going to a line. */
  onDone: () => void;
}) {
  const gt = useGT();
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState("");
  const went = useRef(false);
  const label = gt`Go to line`;
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        went.current = false;
        setValue("");
      }}
    >
      <SharedTooltipTrigger
        label={label}
        render={
          <PopoverTrigger
            aria-label={label}
            render={<Button variant="ghost" size="icon-sm" className="shrink-0" />}
          >
            <HashIcon className="size-3.5" />
          </PopoverTrigger>
        }
      />
      <PopoverPopup
        align="end"
        padding="compact"
        aria-label={label}
        finalFocus={() => {
          if (!went.current) return true;
          onDone();
          return false;
        }}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault();
            const line = Number.parseInt(value, 10);
            if (!Number.isFinite(line)) return;
            went.current = true;
            onGo(Math.min(Math.max(line, 1), lineCount));
            setOpen(false);
          }}
        >
          <Input
            size="compact"
            font="mono"
            className="w-28"
            inputMode="numeric"
            autoComplete="off"
            aria-label={gt`Line in the Markdown file`}
            placeholder={`1–${lineCount}`}
            value={value}
            onChange={(event) => setValue(event.currentTarget.value.replace(/\D/g, ""))}
          />
        </form>
      </PopoverPopup>
    </Popover>
  );
}
