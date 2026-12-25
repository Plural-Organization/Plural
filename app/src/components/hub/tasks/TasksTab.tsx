// The tasks of a channel (ADR 0057). It opens on what is to do now: offered to this person, at work, next, and in
// review. What was put by, what is done and the archive are a line each below, and open as lists of their own.
import type { HubChannel, ProjectRepo, TeamTask } from "@plural/client";
import { ArrowLeftIcon, ChevronRightIcon, GitPullRequestIcon, ListTodoIcon, PaperclipIcon, PlusIcon, SearchIcon, Settings2Icon, ZapIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import type { RoomState } from "~/lib/roomState";
import { asksMe, may, repoName, sectionsOf, waitingHandoff, type TaskMode } from "~/lib/tasks";
import { useOpened } from "~/lib/analytics";
import { cn } from "~/lib/utils";
import { hub } from "~/state/hub";
import type { ReadTask } from "~/state/taskReading";
import { useTaskList, type TaskList } from "~/state/tasks";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { ListSkeleton } from "../../ui/skeleton";
import { Spinner } from "../../ui/spinner";
import { ago } from "../ChannelBlock";
import type { ChatPeople } from "../ChannelChat";
import { PersonAvatar } from "../people";
import { EventsDialog } from "./EventsDialog";
import { addedText, once, personName, Pick, StateMark, taskProblem, Words } from "./parts";
import type { PrepareHost } from "./PrepareTask";
import { ProjectDialog } from "./ProjectDialog";
import { TaskDialog } from "./TaskDialog";
import { TaskForm } from "./TaskForm";

/** What the app around the list does with a task on this computer. */
export interface TaskHost {
  /** Takes it as it was read and starts its session; false when the person changed their mind. Null where no session can start. */
  take: ((task: TeamTask, folder: string, mode: TaskMode, over?: boolean) => Promise<boolean>) | null;
  /** Lets this person's agent write a task from a line. Null where no session can start. */
  prepare: PrepareHost | null;
  /** Fetches what a colleague sent for review into a clone, to read it here. Null where no code is read. */
  read: ReadTask | null;
  folders: string[];
  pickFolder: () => Promise<string | null>;
  /** The session it is worked on in, when this person can open it. */
  sessionOf: (task: TeamTask) => { open: () => void; state: RoomState } | null;
  /** The session of this computer whose work would go with it to a colleague; null when there is none here. */
  workOf: (task: TeamTask) => string | null;
  /** The channel's goal or repositories were changed. */
  onProject: () => void;
  /** A task to open with the tab, by its id: one an agent has just added. */
  open?: string | undefined;
  /** It is on screen, or it could not be. */
  onOpened?: () => void;
}

/** How long the tab says that a task was added. */
const ADDED_MS = 15_000;

type Shelf = "later" | "done" | "archived";

export interface RowProps {
  task: TeamTask;
  people: ChatPeople;
  host: TaskHost;
  titleOf: (id: string) => string | undefined;
  onOpen: (task: TeamTask) => void;
  /** Says yes or no to a suggested one. */
  onAnswer?: ((task: TeamTask, verb: "open" | "drop") => void) | undefined;
  /** Moves one that was put by to what is next. */
  onNext?: ((task: TeamTask) => void) | undefined;
}

/** What to say under a task's title: the one thing that matters for it now. */
function noteOf({ task, people, host, titleOf }: RowProps): string {
  const repo = task.repo ? repoName(task.repo) : null;
  const handoff = waitingHandoff(task);
  if (handoff !== null) {
    const name = personName(people, handoff.by);
    if (handoff.by !== people.me) return handoff.to == null ? t("{name} hands it to whoever takes it first", { name }) : handoff.to === people.me ? t("{name} hands it over to you", { name }) : t("{name} hands it over to {other}", { name, other: personName(people, handoff.to) });
    return handoff.to == null ? t("Waits for whoever takes it first") : t("Waits for {name} to take it", { name: personName(people, handoff.to) });
  }
  if (task.last_verb === "take_over" && task.last_from != null && task.last_by != null) return t("{name} took it over from {other}", { name: personName(people, task.last_by), other: personName(people, task.last_from) });
  if (task.state === "taken") {
    const session = task.taken_by === people.me ? host.sessionOf(task) : null;
    if (session?.state === "waiting") return t("Your agent is waiting for you");
    if (session?.state === "running") return t("Your agent is working");
    if (session?.state === "done") return t("Your agent has finished");
    return [repo, t("taken {time}", { time: ago(task.updated_at) })].filter(Boolean).join(" · ");
  }
  const first = task.waits_for?.[0];
  if (task.state === "open" && first !== undefined) {
    const title = titleOf(first);
    return title === undefined ? t("Waits for another task") : t("Can be taken after “{task}”", { task: title });
  }
  if (task.state === "open" && task.offered_to != null) return task.offered_to === people.me ? t("{name} offers it to you", { name: personName(people, task.offered_by ?? task.created_by) }) : t("Offered to {name}", { name: personName(people, task.offered_to) });
  if (task.state === "review" && task.reviewer != null) return task.reviewer === people.me ? t("{name} asks you to look at the work", { name: personName(people, task.taken_by ?? "") }) : t("{name} is asked to look at it", { name: personName(people, task.reviewer) });
  if (task.state === "done" || task.state === "dropped") return [repo, `${task.state === "done" ? t("Done") : t("Dropped")} ${ago(task.updated_at)}`].filter(Boolean).join(" · ");
  const added = addedText(task, people);
  return [repo, added].filter(Boolean).join(" · ");
}

export function TaskRow(props: RowProps) {
  const { task, people, host, onOpen, onNext, onAnswer } = props;
  const session = host.sessionOf(task);
  const takes = host.take !== null && may("take", task, people.me, people.manages);
  const mine = asksMe(task, people.me);
  // Two buttons leave no room for the title beside them on a phone.
  const answers = onAnswer !== undefined && task.state === "proposed";
  return (
    <li className={cn("group/task relative flex items-center gap-3 border-t px-4 py-3 first:border-t-0 hover:bg-muted/40 phone:px-3", answers && "phone:flex-wrap phone:gap-y-1")}>
      <StateMark task={task} waiting={task.taken_by === people.me && session?.state === "waiting"} className="mt-0.5 self-start" />
      <div className="min-w-0 flex-1">
        {/* The whole row opens the task; the buttons on it lie above. */}
        <button type="button" onClick={() => onOpen(task)} className="block max-w-full truncate text-start text-sm font-medium outline-none after:absolute after:inset-0 focus-visible:after:rounded-lg focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset phone:line-clamp-3 phone:whitespace-normal phone:wrap-anywhere">
          <Words text={task.title} />
        </button>
        <p className="truncate text-xs text-muted-foreground">{noteOf(props)}</p>
      </div>
      {(task.files?.length ?? 0) > 0 ? (
        <span title={t("Files")} aria-label={t("Files: {count}", { count: task.files!.length })} className="flex shrink-0 items-center gap-0.5 text-xs text-muted-foreground tabular-nums">
          <PaperclipIcon className="size-3.5" /> {task.files!.length}
        </span>
      ) : null}
      {task.pull_request ? (
        <a href={task.pull_request} target="_blank" rel="noopener noreferrer" className="relative z-1 flex shrink-0 items-center gap-1 text-xs text-primary hover:underline">
          <GitPullRequestIcon className="size-3.5" /> {t("Pull request")}
        </a>
      ) : null}
      {task.taken_by != null && (task.state === "taken" || task.state === "review") ? (
        <span className="flex w-32 shrink-0 items-center gap-1.5 text-xs phone:w-auto">
          <PersonAvatar profile={people.profiles[task.taken_by]} account={task.taken_by} name={personName(people, task.taken_by)} size={20} />
          <span className="truncate phone:hidden">{task.taken_by === people.me ? t("You") : personName(people, task.taken_by)}</span>
        </span>
      ) : null}
      <span className={cn("relative z-1 flex shrink-0 items-center justify-end gap-1.5", answers && "phone:basis-full")}>
        {answers && may("drop", task, people.me, people.manages) ? (
          <Button size="sm" variant="ghost" onClick={() => onAnswer(task, "drop")}>
            {t("Not needed")}
          </Button>
        ) : null}
        {answers && may("open", task, people.me, people.manages) ? (
          <Button size="sm" variant="outline" onClick={() => onAnswer(task, "open")}>
            {t("Accept")}
          </Button>
        ) : null}
        {onNext !== undefined && may("move", task, people.me, people.manages) ? (
          <Button size="sm" variant="ghost" className="phone:hidden" onClick={() => onNext(task)}>
            {t("Do it next")}
          </Button>
        ) : null}
        {session !== null ? (
          <Button size="sm" variant="outline" onClick={session.open}>
            {t("Open")}
          </Button>
        ) : takes ? (
          <Button size="sm" variant={mine ? "default" : "outline"} onClick={() => onOpen(task)}>
            {t("Take")}
          </Button>
        ) : null}
      </span>
    </li>
  );
}

/** A box of tasks under a heading; nothing where there are none. */
function Section({ title, tasks, accent = false, row }: { title: string; tasks: readonly TeamTask[]; accent?: boolean; row: (task: TeamTask) => ReactNode }) {
  if (tasks.length === 0) return null;
  return (
    <section className={cn("overflow-hidden rounded-xl border", accent && "border-warning/50 bg-warning-surface")}>
      <h3 className={cn("border-b px-4 py-2.5 text-xs font-semibold phone:px-3", accent && "border-warning/30")}>
        {title} <span className="font-normal text-muted-foreground tabular-nums">{tasks.length}</span>
      </h3>
      <ul>{tasks.map(row)}</ul>
    </section>
  );
}

export function NowList({ tasks, me, row }: { tasks: readonly TeamTask[]; me: string; row: (task: TeamTask) => ReactNode }) {
  const { offered, asked, working, next, review, proposed } = sectionsOf(tasks, me);
  return (
    <>
      <Section title={t("Offered to you")} tasks={offered} accent row={row} />
      <Section title={t("Waits for your review")} tasks={asked} accent row={row} />
      <Section title={t("In progress")} tasks={working} row={row} />
      <Section title={t("Suggested")} tasks={proposed} row={row} />
      <Section title={t("Up next")} tasks={next} row={row} />
      <Section title={t("In review")} tasks={review} row={row} />
    </>
  );
}

function Failed({ list }: { list: TaskList }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3 text-sm">
      <span className="flex-1">{t("The tasks did not load: {reason}", { reason: taskProblem(list.error) })}</span>
      <Button size="sm" variant="outline" onClick={list.refresh}>
        {t("Try again")}
      </Button>
    </div>
  );
}

const SHELF: Record<Shelf, string> = { later: "For later", done: "Done", archived: "In the archive" };
const EMPTY: Record<Shelf, string> = { later: "Nothing is put by for later.", done: "Nothing is done yet.", archived: "The archive is empty." };

/** One of the lists below "now", with a search through every task of the channel, the archive too. */
function ShelfView({ shelf, channel, at, repos, row, onBack, onShelf }: { shelf: Shelf; channel: string; at: number; repos: readonly ProjectRepo[]; row: (task: TeamTask, next: boolean) => ReactNode; onBack: () => void; onShelf: (shelf: Shelf) => void }) {
  const [typed, setTyped] = useState("");
  const [words, setWords] = useState("");
  const [mine, setMine] = useState(false);
  const [repo, setRepo] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setWords(typed.trim()), 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const list = useTaskList(channel, { ...(words === "" ? { list: shelf } : { query: words }), ...(mine ? { mine } : {}), ...(repo === "" ? {} : { repo }) }, at);
  const archived = list.counts?.archived ?? 0;
  const filtered = words !== "" || mine || repo !== "";
  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-2">
        <Button size="icon-sm" variant="ghost" className="-ms-2" aria-label={t("Back to the tasks")} title={t("Back to the tasks")} onClick={onBack}>
          <ArrowLeftIcon />
        </Button>
        <h2 className="text-xl font-semibold">
          {t(SHELF[shelf])} <span className="font-normal text-muted-foreground tabular-nums">{list.counts?.[shelf] ?? ""}</span>
        </h2>
      </div>
      <div className="flex flex-wrap gap-2">
        <div className="relative min-w-52 flex-1">
          <SearchIcon className="pointer-events-none absolute start-2.5 top-1/2 z-1 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input type="search" className="[&_input]:ps-8" aria-label={t("Find among all tasks and the archive")} placeholder={t("Find among all tasks and the archive")} value={typed} onChange={(event) => setTyped(event.currentTarget.value)} />
        </div>
        <Button variant={mine ? "secondary" : "outline"} aria-pressed={mine} onClick={() => setMine((on) => !on)}>
          {t("Mine")}
        </Button>
        {repos.length > 1 ? (
          <div className="w-48">
            <Pick label={t("Repository")} value={repo} onPick={setRepo} options={[{ id: "", label: t("All repositories") }, ...repos.map((item) => ({ id: item.id, label: repoName(item.id) }))]} />
          </div>
        ) : null}
      </div>
      {list.error !== null ? <Failed list={list} /> : null}
      {list.items === null ? (
        list.error === null ? <ListSkeleton rows={5} /> : null
      ) : list.items.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted-foreground">{filtered ? t("Nothing found") : t(EMPTY[shelf])}</p>
      ) : (
        <ul className="overflow-hidden rounded-xl border">{list.items.map((task) => row(task, shelf === "later" || task.shelf === "later"))}</ul>
      )}
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        {list.more !== null ? (
          <Button size="sm" variant="ghost" onClick={list.more}>
            {t("Show more")}
          </Button>
        ) : list.loading && list.items !== null ? <Spinner size="sm" /> : null}
        {shelf === "later" && archived > 0 && words === "" ? (
          <button type="button" className="ms-auto text-start hover:text-foreground hover:underline" onClick={() => onShelf("archived")}>
            {t("{count} in the archive. What nobody touched for 30 days goes there.", { count: archived })}
          </button>
        ) : null}
      </div>
    </div>
  );
}

export function TasksTab({ channel, people, host, list, at, writable, creating, onCreating, onRead }: {
  channel: HubChannel;
  people: ChatPeople;
  host: TaskHost;
  /** What is to do now; the channel's header reads its count too. */
  list: TaskList;
  at: number;
  writable: boolean;
  creating: boolean;
  onCreating: (open: boolean) => void;
  /** Opens a colleague's work in place of the list. */
  onRead: (task: TeamTask) => void;
}) {
  useOpened("tasks");
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [opened, setOpened] = useState<TeamTask | null>(null);
  const [editing, setEditing] = useState<TeamTask | null>(null);
  const [project, setProject] = useState(false);
  const [events, setEvents] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // What was just added goes to a list that may be shut: it is said where.
  const [added, setAdded] = useState<TeamTask | null>(null);
  useEffect(() => {
    if (added === null) return;
    const timer = setTimeout(() => setAdded(null), ADDED_MS);
    return () => clearTimeout(timer);
  }, [added]);
  useEffect(() => {
    if (host.open === undefined) return;
    let current = true;
    hub().task(host.open).then(
      (task) => {
        if (!current) return;
        setOpened(task);
        host.onOpened?.();
      },
      (error: unknown) => {
        if (!current) return;
        setProblem(taskProblem(error));
        host.onOpened?.();
      },
    );
    return () => {
      current = false;
    };
  }, [host.open]);
  const repos = channel.repos ?? [];
  const items = list.items ?? [];
  const titleOf = (id: string) => items.find((task) => task.id === id)?.title;
  const next = (task: TeamTask) => {
    setProblem(null);
    void hub().actOnTask(task.id, { verb: "move", shelf: "now" }, once()).catch((error: unknown) => setProblem(taskProblem(error)));
  };
  const [answering, setAnswering] = useState<ReadonlySet<string>>(new Set());
  const answer = (task: TeamTask, verb: "open" | "drop") => {
    if (answering.has(task.id)) return;
    setProblem(null);
    setAnswering((all) => new Set(all).add(task.id));
    const settled = () => setAnswering((all) => new Set([...all].filter((id) => id !== task.id)));
    void hub().actOnTask(task.id, { verb }, once()).catch((error: unknown) => setProblem(taskProblem(error))).finally(settled);
  };
  const row = (task: TeamTask, moves = false) => <TaskRow key={task.id} task={task} people={people} host={host} titleOf={titleOf} onOpen={setOpened} onAnswer={writable ? answer : undefined} onNext={writable && moves && task.shelf === "later" ? next : undefined} />;
  const counts = list.counts;
  const none = counts !== null && counts.now + counts.later + counts.done + counts.archived === 0;
  return (
    <div className="min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-3 px-6 py-6 phone:px-3 phone:py-4">
        {problem !== null ? (
          <p role="alert" className="flex items-center gap-2 rounded-lg bg-error-surface px-3 py-1.5 text-xs text-destructive-foreground">
            <span className="flex-1">{problem}</span>
            <button type="button" className="underline" onClick={() => setProblem(null)}>
              {t("Dismiss")}
            </button>
          </p>
        ) : null}
        {added !== null ? (
          <p role="status" className="flex items-center gap-2 rounded-lg bg-muted px-3 py-1.5 text-xs">
            <span className="min-w-0 flex-1 truncate">{added.shelf === "later" ? t("“{task}” is added for later.", { task: added.title }) : t("“{task}” is added.", { task: added.title })}</span>
            <button type="button" className="underline" onClick={() => { setOpened(added); setAdded(null); }}>
              {t("Open")}
            </button>
          </p>
        ) : null}
        {shelf !== null ? (
          <ShelfView key={shelf} shelf={shelf} channel={channel.id} at={at} repos={repos} row={row} onBack={() => setShelf(shelf === "archived" ? "later" : null)} onShelf={setShelf} />
        ) : (
          <>
            <div className="flex items-start gap-3 pb-1 phone:flex-wrap phone:gap-y-1">
              <div className="min-w-0 flex-1 phone:basis-full">
                <h2 className="text-xl font-semibold wrap-anywhere">{channel.goal || t("Tasks")}</h2>
                <p className="mt-0.5 truncate text-sm text-muted-foreground">{repos.length > 0 ? repos.map((repo) => repoName(repo.id)).join(", ") : people.manages ? t("Name the repositories, so that tasks can be taken.") : t("An admin has not named the repositories yet.")}</p>
              </div>
              {people.manages && writable && repos.length > 0 ? (
                <Button size="sm" variant="ghost" className="phone:-ms-2.5" onClick={() => setEvents(true)}>
                  <ZapIcon /> {t("Events")}
                </Button>
              ) : null}
              {people.manages && writable ? (
                <Button size="sm" variant={repos.length === 0 ? "outline" : "ghost"} onClick={() => setProject(true)}>
                  <Settings2Icon /> {repos.length === 0 ? t("Set up") : t("Goal and repositories")}
                </Button>
              ) : null}
            </div>
            {list.error !== null ? <Failed list={list} /> : null}
            {list.items === null ? (
              list.error === null ? <ListSkeleton rows={6} /> : null
            ) : none ? (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center">
                <ListTodoIcon className="size-8 text-muted-foreground" />
                <p className="text-sm font-medium">{t("No tasks yet")}</p>
                <p className="max-w-md text-sm text-muted-foreground">{t("Write what has to be done. Whoever takes it starts an agent on it, on a branch of its own.")}</p>
                {writable ? (
                  <Button size="sm" className="mt-2" onClick={() => onCreating(true)}>
                    <PlusIcon /> {t("New task")}
                  </Button>
                ) : null}
              </div>
            ) : (
              <>
                <NowList tasks={items} me={people.me} row={(task) => row(task)} />
                {items.length === 0 ? <p className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">{t("Nothing is planned for now. Take something put by for later, or add a task.")}</p> : null}
                {list.more !== null ? (
                  <Button size="sm" variant="ghost" className="self-start" onClick={list.more}>
                    {t("Show more")}
                  </Button>
                ) : null}
                <div className="overflow-hidden rounded-xl border">
                  {(["later", "done"] as const).map((name) => (
                    <button key={name} type="button" onClick={() => setShelf(name)} className="flex w-full items-center gap-2 border-t px-4 py-3 text-start text-sm outline-none first:border-t-0 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset phone:px-3">
                      <ChevronRightIcon className="size-4 text-muted-foreground" />
                      <span className="font-medium">{t(SHELF[name])}</span>
                      <span className="text-muted-foreground tabular-nums">{counts?.[name] ?? 0}</span>
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
      {opened !== null ? <TaskDialog key={opened.id} task={opened} at={at} channel={channel} people={people} host={host} onRead={onRead} onEdit={(task) => { setOpened(null); setEditing(task); }} onOpenTask={setOpened} onClose={() => setOpened(null)} /> : null}
      {creating ? <TaskForm channel={channel} people={people} task={null} host={host} onSaved={setAdded} onClose={() => onCreating(false)} /> : null}
      {editing !== null ? <TaskForm channel={channel} people={people} task={editing} host={host} onSaved={setOpened} onClose={() => setEditing(null)} /> : null}
      {events ? <EventsDialog channel={channel} onClose={() => setEvents(false)} /> : null}
      {project ? <ProjectDialog channel={channel} onSaved={host.onProject} onClose={() => setProject(false)} /> : null}
    </div>
  );
}
