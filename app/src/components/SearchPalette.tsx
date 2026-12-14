// Go anywhere from one box (⌘K): sessions, the rooms and channels of the organization in view, the
// organizations, and what one does most. It only calls what the sidebar and the menus call.
import { Autocomplete } from "@base-ui/react/autocomplete";
import { Building2Icon, CornerDownLeftIcon, DoorOpenIcon, HashIcon, MessageSquareIcon, SearchIcon, TerminalIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { OrganizationView, SharedRoom } from "@plural/client";
import { t } from "~/i18n";
import { searchEntries, type Searchable } from "~/lib/search";
import { useVisits } from "~/state/roomVisits";
import { folderName } from "~/platform";
import type { Organized, WayIn } from "~/state/hub";
import type { Project } from "./AppSidebar";
import { Dialog, DialogPopup } from "./ui/dialog";
import { Kbd } from "./ui/kbd";

interface Entry extends Searchable {
  id: string;
  icon: ReactNode;
  disabled?: boolean;
  run: () => void;
}

export interface Command {
  label: string;
  run: () => void;
}

export function SearchPalette({
  open,
  onOpenChange,
  projects,
  joined,
  organizations,
  view,
  organized,
  wayIn,
  commands,
  onSession,
  onJoined,
  onRoom,
  onChannel,
  onOrganization,
  active = null,
  nameOf,
}: {
  /** The room on screen, left out of the recent ones so the first is the one to go back to. */
  active?: string | null;
  /** A member's name, to find rooms by whose they are. */
  nameOf?: (account: string) => string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projects: Project[];
  joined: { room: string; title: string; host: string | null }[];
  organizations: OrganizationView[] | null;
  view: OrganizationView | null;
  /** Channels and rooms of the organization in view. shortcut: the others are not loaded, so not searched. */
  organized: Organized | null;
  wayIn: (room: SharedRoom) => WayIn;
  commands: Command[];
  onSession: (folder: string, room: string) => void;
  onJoined: (room: string) => void;
  onRoom: (channel: string, room: SharedRoom) => void;
  onChannel: (channel: string) => void;
  onOrganization: (id: string | null) => void;
}) {
  const [query, setQuery] = useState("");
  const input = useRef<HTMLInputElement>(null);
  // What was picked moves the focus itself; only a search that is merely closed gives it back.
  const picked = useRef(false);
  useEffect(() => {
    if (!open) return;
    picked.current = false;
    setQuery("");
  }, [open]);

  const channels = view === null ? [] : (organized?.channels ?? []);
  const owner = (account: string) => (account === view?.me.account_id ? t("You") : (nameOf?.(account) ?? ""));
  const rooms = channels.flatMap((channel) => (organized?.rooms[channel.id] ?? []).map((room) => ({ channel, room })));
  const listed = new Set(rooms.map(({ room }) => room.id));
  const sessions = [
    ...projects
      .flatMap((project) => project.threads.map((thread) => ({ thread, folder: project.folder })))
      .sort((a, b) => b.thread.updatedAt.localeCompare(a.thread.updatedAt))
      .map(({ thread, folder }): Entry & { room: string } => ({
        id: thread.room,
        room: thread.room,
        group: t("Sessions"),
        label: thread.title === "New session" ? t("New session") : thread.title,
        hint: folderName(folder),
        icon: <TerminalIcon />,
        run: () => onSession(folder, thread.room),
      })),
    ...joined.map((item): Entry & { room: string } => ({
      id: item.room,
      room: item.room,
      group: t("Sessions"),
      label: item.title,
      hint: item.host ? t("Hosted by {name}", { name: item.host }) : t("Joined session"),
      icon: <DoorOpenIcon />,
      run: () => onJoined(item.room),
    })),
  ].filter((entry) => !listed.has(entry.room));
  const entries: Entry[] = [
    ...sessions,
    ...rooms.map(({ channel, room }): Entry => {
      const away = wayIn(room).kind === "away";
      return {
        id: room.id,
        group: t("Shared sessions"),
        label: room.title ?? t("New session"),
        hint: [owner(room.owner_account_id), `#${channel.name}`, room.repo, away ? t("The host is offline") : null].filter(Boolean).join(" · "),
        person: owner(room.owner_account_id) || undefined,
        channel: channel.name,
        icon: <MessageSquareIcon />,
        disabled: away,
        run: () => onRoom(channel.id, room),
      };
    }),
    ...channels.map((channel): Entry => ({ id: channel.id, group: t("Channels"), label: channel.name, hint: view?.organization.name, channel: channel.name, icon: <HashIcon />, run: () => onChannel(channel.id) })),
    ...(organizations === null
      ? []
      : [
          ...organizations.map(({ organization }): Entry => ({ id: organization.id, group: t("Organizations"), label: organization.name, icon: <Building2Icon />, run: () => onOrganization(organization.id) })),
          { id: "mine", group: t("Organizations"), label: t("My sessions"), icon: <Building2Icon />, run: () => onOrganization(null) },
        ]),
    ...commands.map((command): Entry => ({ id: `command:${command.label}`, group: t("Commands"), label: command.label, icon: <CornerDownLeftIcon />, run: command.run })),
  ];
  // With nothing typed, the rooms opened last come first: ⌘K and Enter goes back to the one before (ADR 0040).
  const visits = useVisits();
  const recent =
    query.trim() === ""
      ? visits.recent
          .filter((room) => room !== active)
          .flatMap((room) => {
            const found = entries.find((entry) => entry.id === room && !entry.disabled);
            return found ? [{ ...found, id: `recent:${room}`, group: t("Recent") }] : [];
          })
          .slice(0, 6)
      : [];
  const groups = searchEntries([...recent, ...entries], query);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup aria-label={t("Search")} className="row-start-1 mt-[8vh] max-w-xl self-start overflow-hidden p-0" showCloseButton={false} bottomStickOnMobile={false} initialFocus={input} finalFocus={() => !picked.current}>
        <Autocomplete.Root inline open mode="none" items={groups} value={query} onValueChange={setQuery} autoHighlight="always" keepHighlight itemToStringValue={(entry: Entry) => entry.label}>
          <div className="flex items-center gap-2 border-b px-3.5">
            <SearchIcon className="size-4 shrink-0 text-muted-foreground" />
            <Autocomplete.Input ref={input} aria-label={t("Search")} placeholder={t("Search, @person, #channel")} className="h-12 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
            <Kbd>esc</Kbd>
          </div>
          <Autocomplete.Empty>
            <p className="px-4 py-6 text-center text-xs text-muted-foreground">{t("Nothing found")}</p>
          </Autocomplete.Empty>
          <Autocomplete.List className="max-h-[min(24rem,60vh)] overflow-y-auto p-1.5 empty:p-0">
            {(group: { group: string; items: Entry[] }) => (
              <Autocomplete.Group key={group.group} items={group.items}>
                <Autocomplete.GroupLabel className="px-2.5 pt-2 pb-1 text-2xs font-medium text-muted-foreground">{group.group}</Autocomplete.GroupLabel>
                <Autocomplete.Collection>
                  {(entry: Entry) => (
                    <Autocomplete.Item
                      key={entry.id}
                      value={entry}
                      disabled={entry.disabled}
                      onClick={() => {
                        picked.current = true;
                        onOpenChange(false);
                        entry.run();
                      }}
                      className="flex min-w-0 cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm outline-none data-disabled:opacity-55 data-highlighted:bg-accent [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground"
                    >
                      {entry.icon}
                      <span className="min-w-0 truncate">{entry.label}</span>
                      {entry.hint ? <span className="ms-auto max-w-[45%] shrink-0 truncate text-2xs text-muted-foreground">{entry.hint}</span> : null}
                    </Autocomplete.Item>
                  )}
                </Autocomplete.Collection>
              </Autocomplete.Group>
            )}
          </Autocomplete.List>
        </Autocomplete.Root>
      </DialogPopup>
    </Dialog>
  );
}
