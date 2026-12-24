// The right end of the title bar: the sessions at work or with someone else in them, and one place for all
// that waits for this person, from wherever one is. "Work" holds what blocks an agent (approvals, questions,
// knocks) and what colleagues sent (ADR 0026); "People" will hold direct messages, mentions and message
// requests from people who are not contacts (ADR 0039). Nothing that changes a computer is answered here: an approval is allowed where the
// whole command can be read, and a colleague's task opens in a panel of its own.
import { useEffect, useState, type ReactNode } from "react";
import { BellIcon, CheckIcon, ClockIcon, InboxIcon, UsersIcon } from "lucide-react";
import type { HubInboxItem, InboxChoice, PullStanding, TeamTask } from "@plural/client";
import { lang, t } from "~/i18n";
import { cn } from "~/lib/utils";
import { hub, type Inbox } from "~/state/hub";
import { isAnswer, unseenCount, waitingItems as colleagueItems, waitingOn } from "~/state/inbox";
import { activeSessions, isWorking, type Card } from "~/state/mission";
import { useInboxRules } from "~/state/inboxRules";
import { usePulls } from "~/state/useTaskFollow";
import { waitingItems } from "~/state/missionBridge";
import { PersonAvatar } from "./hub/people";
import { newsText, pullName, waitingHandoff } from "~/lib/tasks";
import { taskProblem, Words } from "./hub/tasks/parts";
import { Button } from "./ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "./ui/popover";
import { Tabs, TabsList, TabsPanel, TabsTab } from "./ui/tabs";
import "./mission.css";

const ROW = "flex-col items-start gap-0.5 py-1.5 sm:text-xs";
const KIND = { message: "Message", ask: "Question", task: "Task", review: "Review", handoff: "Handoff" } as const;
const once = () => crypto.randomUUID();

export type BellTab = "work" | "people";

/** The bell's state, held by the app so an alert can open it on the right tab. */
export interface Bell {
  open: boolean;
  tab: BellTab;
  onOpenChange: (open: boolean) => void;
  onTab: (tab: BellTab) => void;
  /** What colleagues sent; null where the hub has no inbox or nobody is signed in. */
  inbox: Inbox | null;
  onInboxChanged: () => void;
  /** Opens a colleague's item in the side panel, where it can be put to work; null opens the rules for senders. */
  onItem: (id: string | null) => void;
  /** Opens a task in its channel; one offered to this person is read whole there before it is taken. */
  onTask: (id: string) => void;
  /** Opens a session of this computer. */
  onRoom: (room: string) => void;
}

export function TitleActivity({ cards, onOpen, bell }: { cards: Card[]; onOpen: (card: Card) => void; bell: Bell }) {
  const active = activeSessions(cards);
  const running = active.filter(({ card }) => isWorking(card)).length;
  const connected = active.reduce((sum, { guests }) => sum + guests.length, 0);
  return (
    <div className="flex items-center gap-1" data-tour="activity">
      {active.length > 0 ? (
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
            {running > 0 ? (
              <>
                <span aria-hidden className="size-1.5 rounded-full bg-success" />
                {t("{count} running", { count: String(running) })}
              </>
            ) : null}
            {connected > 0 ? (
              <span className="flex items-center gap-1" title={t("{count} connected to this computer", { count: String(connected) })}>
                <UsersIcon aria-hidden className="size-3.5" />
                <span aria-hidden>{connected}</span>
                <span className="sr-only">{t("{count} connected to this computer", { count: String(connected) })}</span>
              </span>
            ) : null}
          </MenuTrigger>
          <MenuPopup align="end" className="w-72">
            <MenuGroup>
              <MenuGroupLabel>{t("Active now")}</MenuGroupLabel>
              {active.map(({ card, guests }) => (
                <MenuItem key={card.room} className={ROW} onClick={() => onOpen(card)}>
                  <span className="w-full truncate font-medium">{card.title}</span>
                  <span className="w-full truncate text-muted-foreground">
                    {[
                      card.doing === null ? null : t(card.doing.text, { thing: card.doing.thing }),
                      guests.length > 0 ? t("Connected: {names}", { names: guests.map((person) => person.name).join(", ") }) : null,
                      card.kind === "joined" && card.place ? t("Hosted by {name}", { name: card.place }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </MenuItem>
              ))}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      ) : null}
      <BellButton cards={cards} onOpen={onOpen} bell={bell} />
    </div>
  );
}

function BellButton({ cards, onOpen, bell }: { cards: Card[]; onOpen: (card: Card) => void; bell: Bell }) {
  const now = Date.now();
  const blocking = waitingItems(cards);
  const sent = bell.inbox === null ? [] : colleagueItems(bell.inbox.items, now);
  const unseen = bell.inbox === null ? 0 : unseenCount(bell.inbox.items, now);
  const rules = useInboxRules().length;
  // What this person sent and still waits on; the panel lists it, with Withdraw, even when nothing came in.
  const followed = bell.inbox === null || bell.inbox.sent === null ? 0 : waitingOn(bell.inbox.sent).length;
  const offers = bell.inbox?.offers ?? [];
  // A colleague's remarks on a pull request of this person's, one row for each: they wait for an answer (ADR 0058).
  const remarked = Object.entries(usePulls()).filter(([, pull]) => pull.remarks.length > 0);
  const reviews = bell.inbox?.reviews ?? [];
  const forMe = offers.length + reviews.length + remarked.length;
  const news = (bell.inbox?.news ?? []).filter((task) => newsText(task) !== null);
  const work = blocking.length + sent.length + forMe;
  // An offer counts until it is answered: seeing it is not an answer.
  const waits = blocking.length + forMe;
  const fresh = waits + unseen;
  const label = fresh === 0 ? t("Nothing new for you") : t("{count} waiting for you", { count: String(fresh) });

  // Seeing the Work tab is seeing what colleagues sent; it starts nothing (ADR 0026).
  const unseenIds = sent.filter((item) => item.state === "new").map((item) => item.id).join(",");
  useEffect(() => {
    if (!bell.open || bell.tab !== "work" || unseenIds === "") return;
    void Promise.allSettled(unseenIds.split(",").map((id) => hub().actOnInboxItem(id, { verb: "seen" }, once()))).then(bell.onInboxChanged);
  }, [bell.open, bell.tab, unseenIds]);

  return (
    <Popover
      open={bell.open}
      onOpenChange={(open) => {
        // Opened by hand, it shows what blocks work first; an alert opens it on Work itself.
        if (open && work > 0) bell.onTab("work");
        bell.onOpenChange(open);
      }}
    >
      <PopoverTrigger
        render={<Button size="xs" variant="ghost-muted" className={cn("relative", waits > 0 && "bg-attention/15 text-attention-foreground")} />}
        title={label}
        aria-label={label}
      >
        <InboxIcon />
        {waits > 0 ? <span className="tabular-nums">{fresh}</span> : null}
        {waits === 0 && fresh > 0 ? <span aria-hidden className="absolute end-1 top-1 size-2 rounded-full bg-primary ring-2 ring-sidebar" /> : null}
      </PopoverTrigger>
      <PopoverPopup className="w-96 phone:w-[calc(100vw-1rem)]" aria-label={t("Notifications")}>
        <Tabs value={bell.tab} onValueChange={(value) => bell.onTab(value as BellTab)} className="flex min-h-0 flex-col">
          <div className="flex items-center gap-2 border-b px-2 py-1.5">
            <TabsList>
              <TabsTab value="work">
                {t("Work")}
                {work > 0 ? <Count n={work} warn={waits > 0} /> : null}
              </TabsTab>
              <TabsTab value="people">{t("People")}</TabsTab>
            </TabsList>
          </div>
          <TabsPanel value="work" className="max-h-[min(32rem,70vh)] overflow-y-auto p-1">
            {work === 0 ? <Empty icon={<InboxIcon />} text={t("Nothing waiting for you")} /> : null}
            {forMe > 0 ? (
              <Section title={t("For you")}>
                {offers.map((task) => (
                  <OfferRow key={task.id} task={task} inbox={bell.inbox!} onOpen={() => { bell.onOpenChange(false); bell.onTask(task.id); }} onChanged={bell.onInboxChanged} />
                ))}
                {reviews.map((task) => (
                  <ReviewRow key={task.id} task={task} inbox={bell.inbox!} onOpen={() => { bell.onOpenChange(false); bell.onTask(task.id); }} onChanged={bell.onInboxChanged} />
                ))}
                {remarked.map(([room, pull]) => (
                  <RemarkedRow key={room} pull={pull} onOpen={() => { bell.onOpenChange(false); bell.onRoom(room); }} />
                ))}
              </Section>
            ) : null}
            {blocking.length > 0 ? (
              <Section title={t("Your sessions wait")}>
                {blocking.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start text-xs hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:outline-none phone:text-sm"
                    onClick={() => {
                      const card = cards.find((entry) => entry.room === item.room);
                      bell.onOpenChange(false);
                      if (card) onOpen(card);
                    }}
                  >
                    <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-attention" />
                    <span className="line-clamp-3 min-w-0 flex-1 break-words">{item.label}</span>
                  </button>
                ))}
              </Section>
            ) : null}
            {sent.length > 0 && bell.inbox !== null ? (
              <Section title={t("From colleagues")}>
                {sent.map((item) => (
                  <SentRow key={item.id} item={item} inbox={bell.inbox!} onItem={() => { bell.onOpenChange(false); bell.onItem(item.id); }} onChanged={bell.onInboxChanged} />
                ))}
              </Section>
            ) : null}
            {news.length > 0 ? <News tasks={news} inbox={bell.inbox!} onOpen={(id) => { bell.onOpenChange(false); bell.onTask(id); }} /> : null}
            {(rules > 0 || followed > 0) && bell.inbox !== null ? (
              <div className="mt-1 border-t pt-1">
                {followed > 0 ? <FooterLink onClick={() => { bell.onOpenChange(false); bell.onItem(null); }}>{t("Waiting on colleagues ({count})", { count: String(followed) })}</FooterLink> : null}
                {rules > 0 ? <FooterLink onClick={() => { bell.onOpenChange(false); bell.onItem(null); }}>{t("Your rules for questions ({count})", { count: String(rules) })}</FooterLink> : null}
              </div>
            ) : null}
          </TabsPanel>
          <TabsPanel value="people" className="p-1">
            <Empty icon={<BellIcon />} text={t("Direct messages, mentions and message requests will show up here.")} />
          </TabsPanel>
        </Tabs>
      </PopoverPopup>
    </Popover>
  );
}

function Count({ n, warn }: { n: number; warn: boolean }) {
  return <span className={cn("flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-2xs font-semibold tabular-nums", warn ? "bg-attention text-attention-contrast" : "bg-foreground/15")}>{n}</span>;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="py-1">
      <h3 className="px-2 py-1 text-2xs font-medium text-muted-foreground">{title}</h3>
      {children}
    </section>
  );
}

function Empty({ icon, text }: { icon: ReactNode; text: string }) {
  return (
    <div className="flex flex-col items-center gap-2 px-6 py-8 text-center text-xs text-muted-foreground [&_svg]:size-5 [&_svg]:opacity-60">
      {icon}
      <p>{text}</p>
    </div>
  );
}

function ago(at: string): string {
  const minutes = Math.max(0, Math.round((Date.now() - Date.parse(at)) / 60_000));
  if (minutes < 1) return t("now");
  if (minutes < 60) return t("{count} min", { count: String(minutes) });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t("{count} h", { count: String(hours) });
  return new Date(at).toLocaleDateString(lang());
}

/** A quiet line under the bell's list that opens the inbox panel without an item. */
function FooterLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="flex w-full items-center rounded-lg px-2 py-2 text-start text-2xs text-muted-foreground hover:bg-foreground/5 hover:text-foreground focus-visible:bg-foreground/5 focus-visible:outline-none">
      {children}
    </button>
  );
}

const nameIn = (inbox: Inbox, task: TeamTask, account: string): string => inbox.members[task.organization_id]?.find((member) => member.account_id === account)?.name ?? account;

interface TaskRowProps {
  task: TeamTask;
  inbox: Inbox;
  onOpen: () => void;
  onChanged: () => void;
}

/** A task that waits for this person's answer: who it is from, where, and what they can do. */
function WaitingRow({ task, by, inbox, title, detail, note, answer, onChanged, children }: Omit<TaskRowProps, "onOpen"> & { by: string; title: string; detail?: string | null; /** A colleague's words about the work. */ note?: string | null; answer: { label: string; verb: "decline" | "reviewed" }; children: (busy: boolean) => ReactNode }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const from = nameIn(inbox, task, by);
  const channel = inbox.channels[task.channel_id];
  const act = () => {
    setBusy(true);
    setProblem(null);
    void hub()
      .actOnTask(task.id, { verb: answer.verb }, once())
      .catch((error: unknown) => setProblem(taskProblem(error)))
      .finally(() => {
        setBusy(false);
        onChanged();
      });
  };
  return (
    <div className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-xs phone:text-sm">
      <PersonAvatar profile={undefined} account={by} name={from} size={24} />
      <div className="min-w-0 flex-1">
        <p className="flex items-start gap-1.5">
          <span className="min-w-0 flex-1 font-medium break-words">{title}</span>
          <time className="shrink-0 text-2xs text-muted-foreground" dateTime={task.updated_at}>{ago(task.updated_at)}</time>
        </p>
        <p className="mt-0.5 truncate text-muted-foreground">{[from, channel === undefined ? null : `#${channel}`, detail].filter(Boolean).join(", ")}</p>
        {note ? <p className="mt-1 line-clamp-3 break-words whitespace-pre-line text-foreground/85"><Words text={note} /></p> : null}
        {problem !== null ? <p role="alert" className="mt-1 text-destructive-foreground">{problem}</p> : null}
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {children(busy)}
          <Button size="xs" variant="ghost" disabled={busy} onClick={act}>{answer.label}</Button>
        </div>
      </div>
    </div>
  );
}

/** A task a colleague offered. It is taken in its own window, after the text was read; "Not now" gives it back to the channel. */
export function OfferRow({ onOpen, ...rest }: TaskRowProps) {
  const { task } = rest;
  const handoff = waitingHandoff(task);
  if (handoff !== null) {
    const files = handoff.files ?? 0;
    return (
      <WaitingRow {...rest} by={handoff.by} title={t("Handed over to you: {title}", { title: task.title })} detail={files > 0 ? t("{count} {count:file|files} changed", { count: files }) : null} note={handoff.note ?? null} answer={{ label: t("I can't"), verb: "decline" }}>
        {(busy) => <Button size="xs" disabled={busy} onClick={onOpen}>{t("Look and take")}</Button>}
      </WaitingRow>
    );
  }
  return (
    <WaitingRow {...rest} by={task.offered_by ?? task.created_by} title={t("New task for you: {title}", { title: task.title })} answer={{ label: t("Not now"), verb: "decline" }}>
      {(busy) => <Button size="xs" disabled={busy} onClick={onOpen}>{t("Look and take")}</Button>}
    </WaitingRow>
  );
}

/** Work a colleague asks this person to look at. The remarks are left on the pull request; "I looked at it" tells who asked. */
export function ReviewRow({ onOpen, ...rest }: TaskRowProps) {
  const { task } = rest;
  return (
    <WaitingRow {...rest} by={task.taken_by ?? task.created_by} title={t("Look at the work: {title}", { title: task.title })} detail={pullName(task.pull_request)} answer={{ label: t("I looked at it"), verb: "reviewed" }}>
      {(busy) => (
        <>
          {task.pull_request ? (
            <Button size="xs" disabled={busy} render={<a href={task.pull_request} target="_blank" rel="noopener noreferrer" />}>{t("Pull request")}</Button>
          ) : null}
          <Button size="xs" variant="outline" disabled={busy} onClick={onOpen}>{t("The task")}</Button>
        </>
      )}
    </WaitingRow>
  );
}

const NEWS_SHOWN = 5;

/** What others did with this person's tasks. Nothing is asked here, so it is quiet: not counted and not heard. */
export function News({ tasks, inbox, onOpen }: { tasks: readonly TeamTask[]; inbox: Inbox; onOpen: (id: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? tasks : tasks.slice(0, NEWS_SHOWN);
  return (
    <Section title={t("News")}>
      {shown.map((task) => {
        const by = task.last_by ?? task.updated_by;
        const at = task.last_at ?? task.updated_at;
        const text = t(newsText(task)!, { name: nameIn(inbox, task, by), title: task.title });
        return (
          <button key={task.id} type="button" onClick={() => onOpen(task.id)} className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-start text-xs hover:bg-foreground/5 focus-visible:bg-foreground/5 focus-visible:outline-none phone:text-sm">
            <PersonAvatar profile={undefined} account={by} name={nameIn(inbox, task, by)} size={20} />
            <span className="min-w-0 flex-1 break-words text-muted-foreground">{[text, task.last_verb === "done" || task.last_verb === "review" ? pullName(task.pull_request) : null].filter(Boolean).join(", ")}</span>
            <time className="shrink-0 text-2xs text-muted-foreground" dateTime={at}>{ago(at)}</time>
          </button>
        );
      })}
      {tasks.length > shown.length ? <FooterLink onClick={() => setAll(true)}>{t("Show all ({count})", { count: String(tasks.length) })}</FooterLink> : null}
    </Section>
  );
}

function RemarkedRow({ pull, onOpen }: { pull: PullStanding; onOpen: () => void }) {
  const last = pull.remarks[pull.remarks.length - 1]!;
  return (
    <div className="flex items-start gap-2 rounded-lg px-2 py-1.5 text-xs phone:text-sm">
      <PersonAvatar profile={undefined} account={last.author} name={last.author} size={24} />
      <div className="min-w-0 flex-1">
        <p className="font-medium break-words">{t("Remarks on “{title}”: {count}", { title: pull.task.title, count: String(pull.remarks.length) })}</p>
        <p className="mt-0.5 line-clamp-2 break-words text-muted-foreground">{`${last.author}: ${last.text}`}</p>
        <Button size="xs" variant="outline" className="mt-1.5" onClick={onOpen}>{t("Open")}</Button>
      </div>
    </div>
  );
}

/** One thing a colleague sent: who, what kind, its first lines. A message is put away here; work opens in the panel. */
function SentRow({ item, inbox, onItem, onChanged }: { item: HubInboxItem; inbox: Inbox; onItem: () => void; onChanged: () => void }) {
  const [busy, setBusy] = useState(false);
  const from = inbox.members[item.organization_id]?.find((member) => member.account_id === item.from_account)?.name ?? item.from_account;
  const act = (choice: InboxChoice) => {
    setBusy(true);
    void hub()
      .actOnInboxItem(item.id, choice, once())
      .catch(() => undefined)
      .finally(() => {
        setBusy(false);
        onChanged();
      });
  };
  return (
    <div className="group relative flex items-start gap-2 rounded-lg px-2 py-1.5 hover:bg-foreground/5 focus-within:bg-foreground/5">
      <PersonAvatar profile={undefined} account={item.from_account} name={from} size={24} />
      <button type="button" onClick={onItem} className="min-w-0 flex-1 text-start text-xs outline-none phone:text-sm after:absolute after:inset-0">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-medium">{from}</span>
          <span className="shrink-0 text-muted-foreground">{isAnswer(item) ? t("Answer") : t(KIND[item.kind])}</span>
          {item.state === "accepted" ? <span className="shrink-0 text-muted-foreground">· {t("In work")}</span> : null}
          <time className="ms-auto shrink-0 text-2xs text-muted-foreground" dateTime={item.created_at}>{ago(item.created_at)}</time>
          {item.state === "new" ? <span aria-label={t("New")} className="size-1.5 shrink-0 rounded-full bg-primary" /> : null}
        </span>
        <span className="mt-0.5 line-clamp-2 break-words text-muted-foreground">{item.text}</span>
      </button>
      {item.state !== "accepted" ? (
        <span className="relative z-10 flex shrink-0 gap-0.5 self-center opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 phone:opacity-100">
          {item.kind === "message" ? (
            <Button size="icon-xs" variant="ghost" disabled={busy} title={t("Got it")} aria-label={t("Got it")} onClick={() => act({ verb: "done" })}>
              <CheckIcon />
            </Button>
          ) : null}
          <Button size="icon-xs" variant="ghost" disabled={busy} title={t("Later: in 3 hours")} aria-label={t("Later: in 3 hours")} onClick={() => act({ verb: "snooze", snoozeUntil: new Date(Date.now() + 3 * 3_600_000).toISOString() })}>
            <ClockIcon />
          </Button>
        </span>
      ) : null}
    </div>
  );
}
