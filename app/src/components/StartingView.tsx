// What the window shows the moment a session is asked for, before its host answers: the session's
// last known conversation (or the shape of one), and a composer that waits. Nothing here talks to
// the host, so it appears on the click.
import { SendHorizontalIcon } from "lucide-react";
import { Timeline } from "./chat/Timeline";
import { FeedSkeleton } from "./ui/skeleton";
import { Spinner } from "./ui/spinner";
import { peekParked } from "~/session/useSession";
import { t } from "~/i18n";

export function StartingView({ room, folderName, note }: { room: string | null; folderName: string; note?: string | null }) {
  const known = room === null ? null : peekParked(room);
  return (
    <div className="flex min-h-0 flex-1 flex-col" aria-busy="true">
      <div className="min-h-0 flex-1 overflow-y-auto" ref={(element) => { if (element !== null) element.scrollTop = element.scrollHeight; }}>
        {known !== null && known.feed.items.length > 0 ? (
          <>
            <span className="sr-only" role="status">{t("Starting the agent…")}</span>
            <Timeline items={known.feed.items} meId={known.meId} activity={null} />
          </>
        ) : (
          <FeedSkeleton rows={4} />
        )}
      </div>
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-(--workspace-gutter) pb-4">
        <div className="flex items-center gap-2 rounded-2xl border bg-card px-3.5 py-3 text-sm text-muted-foreground" title={folderName}>
          <Spinner size="sm" />
          <span className="min-w-0 flex-1 truncate">{note ?? t("Starting the agent…")}</span>
          <SendHorizontalIcon className="size-4 opacity-30" aria-hidden />
        </div>
      </div>
    </div>
  );
}
