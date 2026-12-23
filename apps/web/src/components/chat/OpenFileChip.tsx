import { useGT } from "gt-react";
import { FileTextIcon, XIcon } from "lucide-react";
import { Button } from "../ui/button";

/** The file open in a primary panel, which messages link to unless the user turns it off. */
export function OpenFileChip(props: {
  readonly path: string;
  readonly included: boolean;
  readonly onIncludedChange: (included: boolean) => void;
}) {
  const gt = useGT();
  const name = props.path.split("/").at(-1) ?? props.path;
  return (
    <div className="flex min-w-0 px-3 pt-2.5">
      <Button
        size="micro"
        variant={props.included ? "secondary" : "ghost"}
        aria-pressed={props.included}
        aria-label={gt`Link ${{ name }} in messages`}
        title={props.path}
        onClick={() => props.onIncludedChange(!props.included)}
      >
        <FileTextIcon />
        <span className="max-w-48 truncate">{name}</span>
        {props.included ? <XIcon /> : null}
      </Button>
    </div>
  );
}
