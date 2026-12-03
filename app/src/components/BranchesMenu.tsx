// The session header's view of a session's family: the session it was branched from and the
// branches made from it, as a small tree. Picking one opens it.
import { ChevronDownIcon, GitBranchIcon } from "lucide-react";
import { t } from "~/i18n";
import { flatten, type BranchNode } from "~/lib/branches";
import { cn } from "~/lib/utils";
import { agoPhrase as when } from "~/platform";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";


export function BranchesMenu({ family, room, onOpen }: { family: BranchNode; room: string; onOpen: (room: string) => void }) {
  const nodes = flatten(family);
  const current = nodes.find((node) => node.room === room);
  if (current === undefined || nodes.length < 2) return null;
  const parent = current.parent === null ? null : (nodes.find((node) => node.room === current.parent) ?? null);
  const label = parent !== null ? t("Branch of {title}", { title: parent.title }) : nodes.length - 1 === 1 ? t("1 branch") : t("{count} branches", { count: nodes.length - 1 });
  return (
    <Menu>
      <MenuTrigger
        className="group/branches inline-flex h-6 min-w-0 max-w-[45%] shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground outline-none transition-colors duration-200 hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent data-popup-open:text-foreground"
        title={t("Branches of this session")}
      >
        <GitBranchIcon className="size-3.5 shrink-0" />
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDownIcon className="size-3 shrink-0 opacity-70" />
      </MenuTrigger>
      <MenuPopup align="start" className="w-80">
        <MenuGroup>
          <MenuGroupLabel>{t("Branches")}</MenuGroupLabel>
          {nodes.map((node) => {
            const here = node.room === room;
            return (
              <MenuItem key={node.room} onClick={() => !here && onOpen(node.room)} className="items-start py-1.5" style={{ paddingInlineStart: `${0.5 + Math.min(node.depth, 4) * 1}rem` }}>
                <span className="relative mt-0.5 flex size-4 shrink-0 items-center justify-center">
                  {node.depth === 0 ? (
                    <span className={cn("size-1.5 rounded-full", here ? "bg-primary" : "bg-muted-foreground/50")} />
                  ) : (
                    <GitBranchIcon className={cn("size-3.5", here ? "text-primary" : "text-muted-foreground/70")} />
                  )}
                </span>
                <span className="min-w-0 flex-1">
                  <span className={cn("block truncate text-sm", here && "font-medium")}>{node.title}</span>
                  <span className="block truncate text-2xs text-muted-foreground">
                    {here ? t("You are here") : when(node.depth === 0 ? node.updatedAt : node.createdAt)}
                    {node.at !== null ? ` · ${t("from “{prompt}”", { prompt: node.at })}` : ""}
                  </span>
                </span>
              </MenuItem>
            );
          })}
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
