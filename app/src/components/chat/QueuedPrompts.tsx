// The prompts waiting for the agent, attached above the box: they go to it, in this order, once it
// has finished what it is doing. Until then their author can take one back to change it, or remove it.
import { ListOrderedIcon, PencilIcon, XIcon } from "lucide-react";
import { t } from "~/i18n";
import { Button } from "../ui/button";
import { Tip } from "../ui/tip";
import { ComposerBanner } from "./ComposerBanner";
import { CommandChip } from "./Timeline";

export interface Queued {
  id: string;
  text: string;
  /** Someone else's prompt names its author; one's own does not. */
  author: string | null;
  /** The skill or plugin command it came from. */
  via: string | null;
  canEdit: boolean;
  canRemove: boolean;
}

export function QueuedPrompts({ items, busy, onEdit, onRemove }: { items: Queued[]; busy: string | null; onEdit: (id: string) => void; onRemove: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <ComposerBanner.Attachment>
      <ComposerBanner.Root density="comfortable" aria-label={t("Queued messages")}>
        <ComposerBanner.Row>
          <ComposerBanner.Icon>
            <ListOrderedIcon />
          </ComposerBanner.Icon>
          <ComposerBanner.Content className="text-muted-foreground">
            <span className="font-medium text-foreground">{t("Queued")}</span>
            <ComposerBanner.Count className="min-w-0 rounded-full bg-foreground/8 px-1.5 text-2xs">{items.length}</ComposerBanner.Count>
            <ComposerBanner.Separator />
            <span className="truncate">{t("sent to the agent when it is free")}</span>
          </ComposerBanner.Content>
        </ComposerBanner.Row>
        <ComposerBanner.Scroll className="max-h-40">
          <ol className="flex flex-col gap-px pb-0.5">
            {items.map((item, index) => (
              <li key={item.id} className="group/queued grid grid-cols-[var(--composer-banner-icon-column)_minmax(0,1fr)_auto] items-start gap-x-1 rounded-lg py-0.5 hover:bg-foreground/4">
                <span className="pt-0.5 text-center text-2xs text-muted-foreground tabular-nums">{index + 1}</span>
                {/* A preview: the lines run together and two at most show; the whole text is a hover away. */}
                <p className="line-clamp-2 min-w-0 py-0.5 text-xs wrap-break-word text-foreground/85" title={item.text.length > 2000 ? `${item.text.slice(0, 2000)}…` : item.text}>
                  {item.author ? <span className="me-1 font-medium text-muted-foreground">{item.author}:</span> : null}
                  {item.via ? <CommandChip via={item.via} className="me-1.5 py-0" /> : null}
                  {item.text.replace(/\s+/g, " ").trim()}
                </p>
                <span className="flex items-center gap-0.5 opacity-60 transition-opacity group-hover/queued:opacity-100 group-focus-within/queued:opacity-100">
                  {item.canEdit ? (
                    <Tip label={t("Edit before it is sent")} side="top">
                      <Button size="icon-xs" variant="ghost-muted" disabled={busy !== null} aria-label={t("Edit the queued message")} onClick={() => onEdit(item.id)}>
                        <PencilIcon />
                      </Button>
                    </Tip>
                  ) : null}
                  {item.canRemove ? (
                    <Tip label={t("Remove from the queue")} side="top">
                      <Button size="icon-xs" variant="ghost-muted" disabled={busy !== null} aria-label={t("Remove the queued message")} onClick={() => onRemove(item.id)}>
                        <XIcon />
                      </Button>
                    </Tip>
                  ) : null}
                </span>
              </li>
            ))}
          </ol>
        </ComposerBanner.Scroll>
      </ComposerBanner.Root>
    </ComposerBanner.Attachment>
  );
}
