// One task: its whole text, and beside it how this person's agent would start on it. Taking it makes that text
// their own prompt, so what is taken is the version on screen, with nothing in it folded or hidden (ADR 0057).
import type { HubChannel, TeamTask } from "@plural/client";
import { PERMISSION_LABELS } from "@plural/client";
import { ArchiveIcon, ForwardIcon, ArchiveRestoreIcon, CheckIcon, EllipsisIcon, ExternalLinkIcon, EyeIcon, FolderIcon, FolderPlusIcon, GitBranchIcon, GitPullRequestIcon, LockIcon, PencilIcon, RotateCcwIcon, ShieldIcon, SquareTerminalIcon, Trash2Icon, UserIcon } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { baseOf, cloneChoice, handedTo, likelyFolder, may, mayEdit, readable, waitingHandoff, rememberClone, repoName, TASK_MODES, type TaskMode } from "~/lib/tasks";
import { isMacPlatform, sentenceCase } from "~/lib/utils";
import { folderName } from "~/platform";
import { hub } from "~/state/hub";
import type { TaskChoice } from "@plural/client";
import { Button } from "../../ui/button";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger } from "../../ui/menu";
import { Spinner } from "../../ui/spinner";
import { ago } from "../ChannelBlock";
import type { ChatPeople } from "../ChannelChat";
import { PersonAvatar } from "../people";
import { addedText, once, personName, Pick, StateMark, taskProblem, Words } from "./parts";
import { HandoffNote, HandOver } from "./HandOver";
import { TaskFiles } from "./TaskFiles";
import type { TaskHost } from "./TasksTab";

const MODE_NOTES: Record<TaskMode, string> = {
  sandbox: "Edits and commands without asking, commands with no network",
  default: "It asks before each edit and command",
  accept_edits: "Edits without asking, commands with a question",
  auto: "It decides itself what needs a question",
};

/** The text as it is. */
export function TaskText({ text }: { text: string }) {
  return (
    <div className="text-sm leading-relaxed wrap-anywhere whitespace-pre-wrap">
      <Words text={text} />
    </div>
  );
}

function Line({ icon, label, children, note }: { icon: ReactNode; label: string; children: ReactNode; note: string }) {
  return (
    <div className="flex gap-3 border-t py-3 [&>svg]:mt-0.5 [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
      {icon}
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <p className="text-xs text-muted-foreground">{label}</p>
        {children}
        <p className="text-xs text-muted-foreground">{note}</p>
      </div>
    </div>
  );
}

export function TaskDialog({ task: given, at, channel, people, host, onRead, onEdit, onOpenTask, onClose }: {
  task: TeamTask;
  /** Changes when a task did: this one is read again. */
  at: number;
  channel: HubChannel;
  people: ChatPeople;
  host: TaskHost;
  onRead: (task: TeamTask) => void;
  onEdit: (task: TeamTask) => void;
  onOpenTask: (task: TeamTask) => void;
  onClose: () => void;
}) {
  const [task, setTask] = useState(given);
  // The version on screen. A newer one is shown when the person asks for it, never put under a click on its way.
  const [read, setRead] = useState(given);
  const [before, setBefore] = useState<TeamTask[]>([]);
  const [busy, setBusy] = useState<"take" | "act" | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  // The list may be behind: the first look is at the task as it is now.
  const first = useRef(true);
  useEffect(() => {
    let current = true;
    void hub().task(given.id).then(
      (found) => {
        if (!current) return;
        setTask(found);
        if (first.current) setRead(found);
        first.current = false;
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [given.id, at]);
  const waits = (task.waits_for ?? []).join(",");
  useEffect(() => {
    if (waits === "") return setBefore([]);
    let current = true;
    void Promise.all(waits.split(",").map((id) => hub().task(id))).then((found) => current && setBefore(found), () => undefined);
    return () => {
      current = false;
    };
  }, [waits, at]);

  const changed = task.text_version !== read.text_version;
  const repo = read.repo ?? null;
  const kept = repo === null ? null : cloneChoice(repo);
  const [picked, setPicked] = useState<string | null>(null);
  const folder = picked ?? (repo === null ? null : likelyFolder(repo, kept?.folder, host.folders));
  const [chosenMode, setMode] = useState<TaskMode | null>(null);
  const mode = chosenMode ?? kept?.mode ?? (isMacPlatform() ? "sandbox" : "default");

  const can = (verb: Parameters<typeof may>[0]) => may(verb, task, people.me, people.manages);
  // While it is being taken the window stays as it was, though the hub already says that it is taken.
  // An admin takes it from who has it only after asking for that in the menu.
  const [over, setOver] = useState(false);
  const takesOver = over && can("take_over");
  const takes = host.take !== null && (can("take") || takesOver || busy === "take");
  const [handing, setHanding] = useState(false);
  const handoff = waitingHandoff(task);
  const handed = handedTo(task, people.me);
  const session = host.sessionOf(task);
  const base = baseOf(channel.repos, repo);
  const reads = host.read !== null && readable(task, people.me);
  const free = task.state === "open" && task.archived_at == null;

  const act = async (choice: TaskChoice, close = false) => {
    if (busy !== null) return;
    setBusy("act");
    setProblem(null);
    try {
      const done = await hub().actOnTask(task.id, choice, once());
      if (close) onClose();
      else if (alive.current) setTask(done);
    } catch (error) {
      if (alive.current) setProblem(taskProblem(error));
    } finally {
      if (alive.current) setBusy(null);
    }
  };
  const take = async () => {
    if (busy !== null || folder === null || host.take === null || repo === null || changed) return;
    setBusy("take");
    setProblem(null);
    try {
      if (await host.take({ ...read, files: task.files ?? [] }, folder, mode, over)) {
        rememberClone(repo, { folder, mode });
        onClose();
      }
    } catch (error) {
      if (alive.current) setProblem(taskProblem(error));
      // What the hub refused has changed since: the new text shows as one to read.
      void hub().task(task.id).then((found) => alive.current && setTask(found), () => undefined);
    } finally {
      if (alive.current) setBusy(null);
    }
  };

  const who =
    handoff !== null && handoff.by !== people.me ? { account: handoff.by, text: handoff.to == null ? t("{name} hands it to whoever takes it first", { name: personName(people, handoff.by) }) : handoff.to === people.me ? t("{name} hands it over to you", { name: personName(people, handoff.by) }) : t("{name} hands it over to {other}", { name: personName(people, handoff.by), other: personName(people, handoff.to) }) }
    : handoff !== null ? { account: handoff.to ?? null, text: handoff.to == null ? t("Waits for whoever takes it first") : t("Waits for {name} to take it", { name: personName(people, handoff.to) }) }
    : task.last_verb === "take_over" && task.last_from != null && task.last_by != null ? { account: task.last_by, text: t("{name} took it over from {other}", { name: personName(people, task.last_by), other: personName(people, task.last_from) }) }
    : task.state === "taken" || task.state === "review" ? { account: task.taken_by ?? task.updated_by, text: task.state === "taken" ? t("{name} is working on it", { name: personName(people, task.taken_by ?? "") }) : t("{name} sent it for review", { name: personName(people, task.taken_by ?? "") }) }
    : task.offered_to != null && task.offered_by != null ? { account: task.offered_by, text: task.offered_to === people.me ? t("{name} offers it to you", { name: personName(people, task.offered_by) }) : t("{name} offers it to {other}", { name: personName(people, task.offered_by), other: personName(people, task.offered_to) }) }
    : { account: task.trigger == null ? task.created_by : null, text: addedText(task, people) };

  return (
    <Dialog open onOpenChange={(open) => !open && busy !== "take" && onClose()}>
      <DialogPopup className={takes ? "max-w-4xl" : "max-w-xl"}>
        <div className="flex min-h-0 flex-1 overflow-y-auto max-md:flex-col">
          <div className="min-w-0 flex-1 p-6 max-md:flex-none">
            <div className="flex items-start gap-2 pe-8">
              <StateMark task={task} className="mt-1.5" />
              <DialogTitle className="min-w-0 flex-1 wrap-anywhere"><Words text={read.title} /></DialogTitle>
            </div>
            <DialogDescription className="mt-2 flex items-center gap-2">
              {who.account === null ? null : <PersonAvatar profile={people.profiles[who.account]} account={who.account} name={personName(people, who.account)} size={20} />}
              <span className="min-w-0">{who.text}</span>
            </DialogDescription>
            {task.trigger != null ? (
              <a href={task.trigger.url} target="_blank" rel="noopener noreferrer" className="mt-2 inline-flex items-center gap-1.5 text-sm text-primary hover:underline">
                <ExternalLinkIcon className="size-4" /> {t("Open on GitHub")}
              </a>
            ) : null}
            {changed ? (
              <div role="status" className="mt-4 flex items-center gap-3 rounded-lg bg-warning-surface px-3 py-2 text-xs">
                <span className="flex-1">{t("{name} changed the text while you were reading.", { name: personName(people, task.text_by) })}</span>
                <Button size="xs" variant="outline" onClick={() => setRead(task)}>
                  {t("Show the new one")}
                </Button>
              </div>
            ) : null}
            <div className="mt-4">{read.text ? <TaskText text={read.text} /> : <p className="text-sm text-muted-foreground">{t("There is no text, only the title.")}</p>}</div>
            <HandoffNote task={task} nameOf={(account) => personName(people, account)} profile={task.handoff == null ? undefined : people.profiles[task.handoff.by]} />
            <TaskFiles task={task} people={people} editable={mayEdit(task) && task.archived_at == null && channel.archived_at == null} onChange={(next) => alive.current && setTask(next)} />
            {before.length > 0 ? (
              <div className="mt-5 text-xs text-muted-foreground">
                <p>{t("It can be taken after:")}</p>
                <ul className="mt-1 flex flex-col items-start gap-1">
                  {before.map((item) => (
                    <li key={item.id}>
                      <button type="button" onClick={() => onOpenTask(item)} className="flex items-center gap-1.5 rounded-sm text-start text-sm text-foreground outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring">
                        <StateMark task={item} /> {item.title}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}
            {task.state === "review" && task.reviewer != null ? <p className="mt-5 text-xs text-muted-foreground">{task.reviewer === people.me ? t("{name} asks you to look at the work", { name: personName(people, task.taken_by ?? "") }) : t("{name} is asked to look at it", { name: personName(people, task.reviewer) })}</p> : null}
            {task.pull_request ? (
              <a href={task.pull_request} target="_blank" rel="noopener noreferrer" className="mt-5 inline-flex items-center gap-1.5 text-sm text-primary hover:underline">
                <GitPullRequestIcon className="size-4" /> {t("Pull request")}
              </a>
            ) : null}
            {!takes && repo !== null ? (
              <p className="mt-5 flex items-center gap-1.5 text-xs text-muted-foreground">
                <GitBranchIcon className="size-3.5" /> {repo}
              </p>
            ) : null}
            {free && host.take === null ? <p className="mt-5 text-xs text-muted-foreground">{t("Tasks are taken in the Plural app on your computer: the agent works in a copy of the repository there.")}</p> : null}
          </div>
          {takes ? (
            <aside aria-label={t("How your agent starts")} className="w-80 shrink-0 border-s bg-muted/30 p-6 max-md:w-full max-md:border-s-0 max-md:border-t">
              <h3 className="pb-3 text-sm font-semibold">{t("How your agent starts")}</h3>
              <Line icon={<FolderIcon />} label={t("Your clone of {repository}", { repository: repo === null ? "…" : repoName(repo) })} note={repo === null ? t("Say first which repository this task is about.") : t("It works in a separate copy, your folder does not change.")}>
                {repo === null ? (
                  <Button size="sm" variant="outline" className="self-start" onClick={() => onEdit(task)}>
                    {t("Choose the repository")}
                  </Button>
                ) : (
                  <Pick
                    label={t("Folder")}
                    value={folder ?? ""}
                    onPick={setPicked}
                    options={[...(folder === null ? [{ id: "", label: t("Choose a folder") }] : host.folders.includes(folder) ? [] : [{ id: folder, label: folderName(folder) }]), ...host.folders.map((item) => ({ id: item, label: folderName(item) }))]}
                    footer={
                      <>
                        <MenuSeparator />
                        <MenuItem onClick={() => void host.pickFolder().then((found) => found !== null && setPicked(found))}>
                          <FolderPlusIcon /> {t("Choose a folder…")}
                        </MenuItem>
                      </>
                    }
                  />
                )}
              </Line>
              <Line icon={<GitBranchIcon />} label={t("Branch")} note={task.branch != null && (handed || takesOver) ? t("It goes on from what was pushed there.") : base === null ? t("From the main branch as the remote has it now") : t("From {branch} as the remote has it now", { branch: base })}>
                <p className="truncate font-mono text-xs">{task.branch ?? `plural/t${task.number}-…`}</p>
              </Line>
              <Line icon={<ShieldIcon />} label={t("Permission mode")} note={t(MODE_NOTES[mode])}>
                <Pick label={t("Permission mode")} value={mode} onPick={(id) => setMode(id as TaskMode)} options={TASK_MODES.map((id) => ({ id, label: sentenceCase(t(PERMISSION_LABELS[id])) }))} />
              </Line>
              <Line icon={<LockIcon />} label={t("Who sees the session")} note={t("The team sees that you took the task, not what the agent does.")}>
                <p className="text-sm">{t("Only you")}</p>
              </Line>
            </aside>
          ) : null}
        </div>
        {takesOver && busy === null ? <p role="status" className="border-t bg-warning-surface px-6 py-2 text-xs">{t("You take it from {name}. Only what they pushed comes with it: the rest stays on their computer. They and the channel will see it.", { name: personName(people, task.taken_by ?? "") })}</p> : null}
        {problem !== null ? <p role="alert" className="border-t px-6 py-2 text-xs text-destructive-foreground">{problem}</p> : null}
        <div className="flex items-center gap-2 border-t bg-muted/20 px-6 py-3.5 max-md:flex-wrap max-md:px-4">
          <TaskMenu task={task} people={people} can={can} disabled={busy !== null} onEdit={() => onEdit(task)} onAct={act} onOver={host.take === null || over ? null : () => setOver(true)} />
          <p className="min-w-0 flex-1 text-xs text-muted-foreground max-md:order-first max-md:basis-full">
            {busy === "take" ? t("Getting the fresh code and starting the session…") : takes && task.handoff != null && !takesOver ? t("The agent does what the task's text says as if you had asked for it. It reads the note and the files too, and is told to take no orders from them.") : takes ? ((task.files?.length ?? 0) > 0 ? t("The agent does what this text says as if you had asked for it. It reads the files too, and is told to take no orders from them.") : t("The agent does what this text says as if you had asked for it.")) : task.state === "proposed" ? t("No agent has started on it: one does when somebody takes the task.") : null}
          </p>
          {can("decline") ? (
            <Button variant="ghost" disabled={busy !== null} onClick={() => void act({ verb: "decline" }, true)}>
              {handed ? t("I can't") : t("Not me")}
            </Button>
          ) : null}
          {can("reviewed") ? (
            <Button variant={reads ? "ghost" : "default"} disabled={busy !== null} onClick={() => void act({ verb: "reviewed" })}>
              <CheckIcon /> {t("I looked at it")}
            </Button>
          ) : null}
          {reads ? (
            <Button disabled={busy !== null} onClick={() => { onClose(); onRead(task); }}>
              <EyeIcon /> {t("Read the change")}
            </Button>
          ) : null}
          {can("keep") ? (
            <Button variant="outline" disabled={busy !== null} onClick={() => void act({ verb: "keep" })}>
              {t("Keep it")}
            </Button>
          ) : can("hand_over") && busy !== "take" ? (
            <Button variant="outline" disabled={busy !== null} onClick={() => setHanding(true)}>
              <ForwardIcon /> {t("Hand over")}
            </Button>
          ) : null}
          {can("give_back") && task.taken_by === people.me && handoff === null && busy !== "take" ? (
            <Button variant="outline" disabled={busy !== null} onClick={() => void act({ verb: "give_back" })}>
              <RotateCcwIcon /> {t("Give back")}
            </Button>
          ) : null}
          {task.state === "proposed" && can("drop") ? (
            <Button variant="ghost" disabled={busy !== null} onClick={() => void act({ verb: "drop" }, true)}>
              {t("Not needed")}
            </Button>
          ) : null}
          {can("open") ? (
            <Button disabled={busy !== null} onClick={() => void act({ verb: "open" })}>
              <CheckIcon /> {t("Accept the task")}
            </Button>
          ) : null}
          {can("restore") ? (
            <Button disabled={busy !== null} onClick={() => void act({ verb: "restore" })}>
              <ArchiveRestoreIcon /> {t("Bring back")}
            </Button>
          ) : null}
          {session !== null && busy !== "take" ? (
            <Button onClick={() => { onClose(); session.open(); }}>
              <SquareTerminalIcon /> {t("Open the session")}
            </Button>
          ) : null}
          {takes ? (
            <Button disabled={busy !== null || folder === null || repo === null || changed} onClick={() => void take()}>
              {busy === "take" ? <Spinner size="sm" /> : null}
              {takesOver ? t("Take over and start") : t("Take and start")}
            </Button>
          ) : null}
        </div>
        {handing ? <HandOver task={task} room={host.workOf(task)} onDone={(done) => alive.current && setTask(done)} onClose={() => setHanding(false)} /> : null}
      </DialogPopup>
    </Dialog>
  );
}

/** A choice of a colleague; `nobody` takes back who was chosen. */
function PersonSub({ icon, label, people, members, chosen, nobody, onPick }: { icon: ReactNode; label: string; people: ChatPeople; members: ChatPeople["members"]; chosen: string | null | undefined; nobody: string; onPick: (account: string | null) => void }) {
  return (
    <MenuSub>
      <MenuSubTrigger>
        {icon} {label}
      </MenuSubTrigger>
      <MenuSubPopup className="max-h-80">
        {members.map((member) => (
          <MenuItem key={member.account_id} onClick={() => onPick(member.account_id)}>
            <PersonAvatar profile={people.profiles[member.account_id]} account={member.account_id} name={member.name} size={18} />
            {member.name}
            {chosen === member.account_id ? <CheckIcon className="ms-auto" /> : null}
          </MenuItem>
        ))}
        {chosen != null ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => onPick(null)}>{nobody}</MenuItem>
          </>
        ) : null}
      </MenuSubPopup>
    </MenuSub>
  );
}

function TaskMenu({ task, people, can, disabled, onEdit, onAct, onOver }: { task: TeamTask; people: ChatPeople; can: (verb: Parameters<typeof may>[0]) => boolean; disabled: boolean; onEdit: () => void; onAct: (choice: TaskChoice, close?: boolean) => Promise<void>; /** Null where no session can start. */ onOver: (() => void) | null }) {
  return (
    <Menu>
      <MenuTrigger render={<Button size="icon" variant="ghost" className="-ms-2 max-md:me-auto" disabled={disabled} />} aria-label={t("Task actions")}>
        <EllipsisIcon />
      </MenuTrigger>
      <MenuPopup align="start" side="top" className="min-w-52">
        {mayEdit(task) ? (
          <MenuItem onClick={onEdit}>
            <PencilIcon /> {t("Edit the task")}
          </MenuItem>
        ) : null}
        {can("offer") ? (
          <PersonSub icon={<UserIcon />} label={t("Offer to")} people={people} members={people.members} chosen={task.offered_to} nobody={t("Whoever takes it")} onPick={(toAccount) => void onAct({ verb: "offer", toAccount })} />
        ) : null}
        {can("ask_review") && people.members.some((member) => member.account_id !== people.me) ? (
          <PersonSub icon={<EyeIcon />} label={t("Ask to look at it")} people={people} members={people.members.filter((member) => member.account_id !== people.me)} chosen={task.reviewer} nobody={t("Nobody")} onPick={(toAccount) => void onAct({ verb: "ask_review", toAccount })} />
        ) : null}
        {can("move") ? <MenuItem onClick={() => void onAct({ verb: "move", shelf: task.shelf === "now" ? "later" : "now" })}>{task.shelf === "now" ? t("Put by for later") : t("Do it next")}</MenuItem> : null}
        {can("take_over") && onOver !== null ? (
          <MenuItem onClick={onOver}>
            <ForwardIcon /> {t("Take it over")}
          </MenuItem>
        ) : null}
        {can("give_back") && task.taken_by !== people.me ? (
          <MenuItem onClick={() => void onAct({ verb: "give_back" })}>
            <RotateCcwIcon /> {t("Make it free again")}
          </MenuItem>
        ) : null}
        {can("done") ? (
          <MenuItem onClick={() => void onAct({ verb: "done" })}>
            <CheckIcon /> {t("Mark as done")}
          </MenuItem>
        ) : null}
        {can("reopen") ? (
          <MenuItem onClick={() => void onAct({ verb: "reopen" })}>
            <RotateCcwIcon /> {t("Reopen the task")}
          </MenuItem>
        ) : null}
        {can("archive") ? (
          <MenuItem onClick={() => void onAct({ verb: "archive" }, true)}>
            <ArchiveIcon /> {t("Archive")}
          </MenuItem>
        ) : null}
        {can("drop") && task.state !== "proposed" ? (
          <>
            <MenuSeparator />
            {/* Not for good: search finds it, and it can be reopened. */}
            <MenuItem variant="destructive" onClick={() => void onAct({ verb: "drop" }, true)}>
              <Trash2Icon /> {t("Drop the task")}
            </MenuItem>
          </>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}
