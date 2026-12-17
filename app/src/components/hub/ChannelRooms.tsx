// A channel's people and the rooms each of them has in it, down the right of its chat (ADR 0040).
// This person comes first, then everyone with a room at work, the rest as a row of faces. People are
// ordered by their last activity, and nothing moves while the pointer or focus is in the column, so a
// row is where it was when it is reached for.
import { ChevronRightIcon, LayoutGridIcon, LockIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { HubChannel, OrgMember, Profile, RoomEntryRequest, RoomVisibility, SharedRoom } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { reason, shell } from "~/platform";
import { changedAt, roomState, STATE_ORDER, type RoomState } from "~/lib/roomState";
import { hub, type WayIn } from "~/state/hub";
import { useMission } from "~/state/mission";
import { useVisits } from "~/state/roomVisits";
import type { HubAsk } from "../HubDialogs";
import { Button } from "../ui/button";
import { RoomMenu, RoomPreview, useFolded } from "./ChannelBlock";
import { AskIn, RoomPeople } from "./RoomEntry";
import { PersonAvatar } from "./people";
import { StateDot } from "./SidebarRooms";

export interface ChannelRoomsProps {
  channel: HubChannel;
  rooms: SharedRoom[];
  members: OrgMember[];
  profiles: Record<string, Profile>;
  me: string;
  manages: boolean;
  /** The rooms this person is in as a visitor, which they may leave. */
  joined: ReadonlySet<string>;
  active: string | null;
  entries: RoomEntryRequest[];
  wayIn: (room: SharedRoom) => WayIn;
  onOpen: (room: SharedRoom) => void;
  onLeave: (room: string) => void;
  onRemoveRoom: (channel: string, room: string) => void;
  onAsk: (ask: HubAsk) => void;
  onNew: () => void;
  /** Mission control, showing this channel's rooms. */
  onAll: () => void;
  refresh: () => void;
}

const LIVE: ReadonlySet<RoomState> = new Set(["waiting", "running", "done"]);
const ROOMS_SHOWN = 3;

interface Person {
  account: string;
  rooms: { room: SharedRoom; state: RoomState }[];
  live: number;
  last: number;
}

export function ChannelRooms({ channel, rooms, members, profiles, me, manages, joined, active, entries, wayIn, onOpen, onLeave, onRemoveRoom, onAsk, onNew, onAll, refresh }: ChannelRoomsProps) {
  const cards = useMission();
  const visits = useVisits();
  const fold = useFolded();
  const [door, setDoor] = useState<{ kind: "ask" | "people"; room: SharedRoom } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [restShown, setRestShown] = useState(false);
  const [moreOf, setMoreOf] = useState<ReadonlySet<string>>(new Set());
  const cardOf = new Map(cards.map((card) => [card.room, card]));
  const stateOf = (room: SharedRoom) => roomState(room, cardOf.get(room.id), active === room.id ? Date.now() : visits.seen[room.id], visits.finished[room.id]);
  const nameOf = (account: string) => (account === me ? t("You") : (members.find((member) => member.account_id === account)?.name ?? ""));

  const byPerson = new Map<string, Person>();
  for (const room of rooms) {
    const person = byPerson.get(room.owner_account_id) ?? { account: room.owner_account_id, rooms: [], live: 0, last: 0 };
    const state = stateOf(room);
    person.rooms.push({ room, state });
    if (LIVE.has(state)) person.live++;
    person.last = Math.max(person.last, changedAt(room, cardOf.get(room.id)));
    byPerson.set(room.owner_account_id, person);
  }
  // Within a person, rooms keep the order they were made in; the dot tells the state.
  for (const person of byPerson.values()) person.rooms.sort((a, b) => a.room.created_at.localeCompare(b.room.created_at));

  // The order of people holds while the pointer or focus is in the column.
  const held = useRef(false);
  const order = useRef<string[]>([]);
  const fresh = [...byPerson.values()].filter((person) => person.account !== me && person.live > 0).sort((a, b) => b.last - a.last).map((person) => person.account);
  if (!held.current) order.current = fresh;
  const working = [...order.current.filter((account) => fresh.includes(account)), ...fresh.filter((account) => !order.current.includes(account))].map((account) => byPerson.get(account)!);
  const rest = members.filter((member) => member.account_id !== me && !working.some((person) => person.account === member.account_id));
  const mine = byPerson.get(me);
  const running = rooms.filter((room) => stateOf(room) === "running").length;

  const setVisibility = (room: SharedRoom, visibility: RoomVisibility) => {
    setProblem(null);
    hub()
      .updateRoom(room.channel_id, room.id, { visibility })
      .then(() => {
        refresh();
        if (visibility !== "open" && room.visibility === "open") setDoor({ kind: "people", room: { ...room, visibility } });
      }, (error: unknown) => setProblem(reason(error)));
  };

  const row = ({ room, state }: { room: SharedRoom; state: RoomState }) => {
    const way = wayIn(room);
    const outside = room.entry === "none" || room.entry === "asked";
    const card = cardOf.get(room.id);
    const note = room.entry === "asked" ? t("Request sent") : state === "running" ? (card?.doing ? t(card.doing.text, { thing: card.doing.thing }) : room.activity) : state === "waiting" ? t("Waiting for you") : null;
    return (
      <RoomMenu key={room.id} room={room} me={me} manages={manages} joined={joined} entries={entries} onAsk={onAsk} onPeople={(item) => setDoor({ kind: "people", room: item })} onVisibility={setVisibility} onLeave={onLeave} onRemoveRoom={onRemoveRoom}>
        <RoomPreview room={room} ownerName={nameOf(room.owner_account_id)} repo={room.repo ?? null} way={way} onOpen={() => onOpen(room)} onAskIn={() => setDoor({ kind: "ask", room })}>
          <button
            type="button"
            data-active={active === room.id || undefined}
            disabled={outside ? room.entry === "asked" : way.kind === "away"}
            onClick={() => (outside ? setDoor({ kind: "ask", room }) : onOpen(room))}
            className="flex w-full min-w-0 items-start gap-2 rounded-md py-1 ps-2 pe-7 text-start text-sm hover:bg-accent/60 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent data-active:bg-accent"
          >
            <StateDot state={state} className="mt-1.5" />
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-1">
                <span className={cn("min-w-0 flex-1 truncate", state === "done" && "font-semibold")}>{room.title ?? t("New session")}</span>
                {room.visibility !== "open" ? <LockIcon className="size-3 shrink-0 text-muted-foreground" aria-label={t("Private")} /> : null}
              </span>
              {note ? <span className={cn("block truncate text-2xs", state === "running" ? "text-success" : state === "waiting" ? "text-warning" : "text-muted-foreground")}>{note}</span> : null}
            </span>
          </button>
        </RoomPreview>
      </RoomMenu>
    );
  };

  const personBlock = (person: Person, liveOnly: boolean) => {
    const key = `p:${channel.id}:${person.account}`;
    const open = person.account === me || !fold.folded(key);
    const listed = liveOnly ? person.rooms.filter((item) => LIVE.has(item.state)) : person.rooms;
    const more = moreOf.has(person.account);
    const shown = more ? listed : listed.slice(0, ROOMS_SHOWN);
    const idle = person.rooms.length - listed.length;
    const best = person.rooms.reduce<RoomState>((top, item) => (STATE_ORDER[item.state] < STATE_ORDER[top] ? item.state : top), "offline");
    return (
      <section key={person.account} className="mb-1">
        <button type="button" aria-expanded={open} disabled={person.account === me} onClick={() => fold.toggle(key)} className="flex w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-start hover:bg-accent/60 disabled:hover:bg-transparent">
          <PersonAvatar profile={profiles[person.account]} account={person.account} name={nameOf(person.account)} size={22} presence={profiles[person.account]?.presence ?? null} />
          <span className="min-w-0 flex-1 truncate text-sm font-medium">{nameOf(person.account)}</span>
          {open ? null : <StateDot state={best} />}
          <span className="text-2xs tabular-nums text-muted-foreground">{person.rooms.length}</span>
          {person.account === me ? null : <ChevronRightIcon className={cn("size-3.5 text-muted-foreground transition-transform", open && "rotate-90")} />}
        </button>
        {open ? (
          <div className="ms-3 flex flex-col gap-px">
            {shown.map(row)}
            {listed.length > ROOMS_SHOWN ? (
              <button type="button" onClick={() => setMoreOf((was) => new Set(more ? [...was].filter((item) => item !== person.account) : [...was, person.account]))} className="h-6 rounded-md ps-2 text-start text-xs text-muted-foreground hover:text-foreground">
                {more ? t("Show fewer") : t("{count} more", { count: String(listed.length - ROOMS_SHOWN) })}
              </button>
            ) : null}
            {idle > 0 ? <p className="ps-2 text-2xs text-muted-foreground">{t("{count} idle", { count: String(idle) })}</p> : null}
          </div>
        ) : null}
      </section>
    );
  };

  // Leaving the column lets the order catch up at once.
  const [, redraw] = useState(0);
  const release = () => {
    held.current = false;
    redraw((count) => count + 1);
  };
  useEffect(() => () => void (held.current = false), []);

  return (
    <aside
      aria-label={t("People and rooms")}
      onPointerEnter={() => (held.current = true)}
      onPointerLeave={release}
      onFocus={() => (held.current = true)}
      onBlur={(event) => !event.currentTarget.contains(event.relatedTarget as Node | null) && release()}
      className="absolute inset-y-0 end-0 z-10 w-64 shrink-0 overflow-y-auto [scrollbar-gutter:stable] border-s bg-background px-2 py-3 shadow-xl [--ring-bg:var(--color-background)] lg:static lg:bg-sidebar/40 lg:shadow-none phone:absolute phone:inset-0 phone:z-20 phone:block phone:w-full phone:border-s-0 phone:bg-background"
    >
      <div className="flex items-center gap-2 px-2 pb-2">
        <p className="min-w-0 flex-1 truncate text-2xs font-semibold tracking-wide text-muted-foreground uppercase">{t("People and rooms")}</p>
        {running > 0 ? <span className="shrink-0 text-2xs tabular-nums text-success">{t("{count} working", { count: String(running) })}</span> : null}
        {shell().can.host ? (
          <Button size="icon-xs" variant="ghost" title={t("New session here")} aria-label={t("New session here")} onClick={onNew}>
            <PlusIcon />
          </Button>
        ) : null}
      </div>
      {problem !== null ? <p role="alert" className="mx-1 mb-2 rounded-lg bg-error-surface px-2 py-1.5 text-2xs text-destructive-foreground">{problem}</p> : null}
      {rooms.length === 0 ? (
        <div className="px-2 py-2 text-xs text-muted-foreground">
          <p>{t("No sessions in this channel yet.")}</p>
          {shell().can.host ? (
            <Button size="xs" variant="outline" className="mt-2" onClick={onNew}>
              <PlusIcon /> {t("Start a session here")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {mine ? personBlock(mine, false) : null}
      {working.map((person) => personBlock(person, true))}
      {rest.length > 0 ? (
        <section className="mt-1">
          <button type="button" aria-expanded={restShown} onClick={() => setRestShown((shown) => !shown)} className="flex w-full min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-start hover:bg-accent/60">
            <span className="flex -space-x-1.5">
              {rest.slice(0, 5).map((member) => (
                <PersonAvatar key={member.account_id} profile={profiles[member.account_id]} account={member.account_id} name={member.name} size={20} className="rounded-full ring-2 ring-(--ring-bg)" />
              ))}
            </span>
            <span className="min-w-0 flex-1 truncate text-xs text-muted-foreground">{t("{count} not active", { count: String(rest.length) })}</span>
            <ChevronRightIcon className={cn("size-3.5 text-muted-foreground transition-transform", restShown && "rotate-90")} />
          </button>
          {restShown
            ? rest.map((member) => {
                const person = byPerson.get(member.account_id);
                return person ? (
                  personBlock(person, false)
                ) : (
                  <div key={member.account_id} className="flex items-center gap-2 px-2 py-1 opacity-60">
                    <PersonAvatar profile={profiles[member.account_id]} account={member.account_id} name={member.name} size={22} presence={profiles[member.account_id]?.presence ?? null} />
                    <span className="min-w-0 flex-1 truncate text-sm">{member.name}</span>
                  </div>
                );
              })
            : null}
        </section>
      ) : null}
      {rooms.length > 0 ? (
        <Button size="xs" variant="outline" className="mt-3 w-full" onClick={onAll}>
          <LayoutGridIcon /> {t("All sessions in this channel")} · {rooms.length}
        </Button>
      ) : null}
      {door?.kind === "ask" ? <AskIn room={door.room} ownerName={nameOf(door.room.owner_account_id)} onClose={() => { setDoor(null); refresh(); }} /> : null}
      {door?.kind === "people" ? <RoomPeople room={door.room} members={members} entries={entries} me={me} onChanged={refresh} onClose={() => setDoor(null)} /> : null}
    </aside>
  );
}
