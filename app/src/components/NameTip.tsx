// A session's name in full on hover, beside its row: a row shows only what fits. With the first
// prompt under it, when the name says it shorter, and where the session is.
import type { ReactElement } from "react";
import { FolderIcon, HashIcon } from "lucide-react";
import { cn } from "~/lib/utils";
import { folderName } from "~/platform";
import { Tooltip, TooltipPopup, TooltipTrigger } from "./ui/tooltip";

export interface NameCard {
  title: string;
  /** The first prompt, in one line. */
  asked?: string | undefined;
  /** Something else to know of it, such as which agent it comes from. */
  note?: string | null | undefined;
  channel?: string | null | undefined;
  folder?: string | null | undefined;
  /** Whose session it is, when someone else's. */
  owner?: string | null | undefined;
}

/** The first prompt when it says more than the title does: a title may be its own start, cut with "…". */
export function askedBeside(title: string, asked: string | undefined): { title: string; asked: string | null } {
  if (!asked || asked === title) return { title, asked: null };
  const start = title.endsWith("…") ? title.slice(0, -1) : null;
  // Cut short, the title adds nothing to the prompt it begins.
  if (start !== null && asked.startsWith(start.replace(/\s+/g, " "))) return { title: asked, asked: null };
  return { title, asked };
}

export function NameCardBody({ title, asked, note, channel, folder, owner }: NameCard) {
  const said = askedBeside(title, asked);
  const where = Boolean(channel || folder || owner);
  return (
    <span className="flex flex-col gap-1 py-1 text-pretty">
      <span className={cn("line-clamp-[12] text-sm", said.asked !== null && "font-medium")}>{said.title}</span>
      {said.asked !== null ? <span className="line-clamp-6 text-muted-foreground">{said.asked}</span> : null}
      {note ? <span className="text-muted-foreground">{note}</span> : null}
      {where ? (
        <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-muted-foreground">
          {owner ? <span>{owner}</span> : null}
          {channel ? (
            <span className="inline-flex items-center gap-0.5">
              <HashIcon className="size-3 shrink-0" />
              {channel}
            </span>
          ) : null}
          {folder ? (
            <span className="inline-flex items-center gap-1">
              <FolderIcon className="size-3 shrink-0" />
              {folderName(folder)}
            </span>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

export function NameTip({ children, ...card }: NameCard & { children: ReactElement }) {
  return (
    <Tooltip>
      <TooltipTrigger delay={450} render={children} />
      <TooltipPopup side="right" align="start" sideOffset={10} className="max-w-72">
        <NameCardBody {...card} />
      </TooltipPopup>
    </Tooltip>
  );
}
