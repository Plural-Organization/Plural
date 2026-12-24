// A new task, or a change to one: what to do and when it is done, where its code is, and to whom it is offered.
import type { HubChannel, NewTaskFile, TeamTask } from "@plural/client";
import { SparklesIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import type { PreparedTask } from "~/lib/prepareTask";
import { cloneChoice, hasWords, lengthOf, likelyFolder, MAX_TEXT, MAX_TITLE, repoName } from "~/lib/tasks";
import { MAX_TASK_FILES } from "~/lib/taskFiles";
import type { Pending } from "~/state/attachments";
import { hub } from "~/state/hub";
import { Button } from "../../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import type { ChatPeople } from "../ChannelChat";
import { PersonAvatar } from "../people";
import { once, personName, Pick, Room, taskProblem } from "./parts";
import { PrepareTask } from "./PrepareTask";
import { PendingFiles, readyFiles, takesFiles } from "./TaskFiles";
import type { TaskHost } from "./TasksTab";

const NONE = "";

export function TaskForm({ channel, people, task, host, onSaved, onClose }: {
  channel: HubChannel;
  people: ChatPeople;
  /** The task to change; null for a new one. */
  task: TeamTask | null;
  host: Pick<TaskHost, "prepare" | "folders" | "pickFolder">;
  onSaved: (task: TeamTask) => void;
  onClose: () => void;
}) {
  const repos = channel.repos ?? [];
  const [title, setTitle] = useState(task?.title ?? "");
  const [text, setText] = useState(task?.text ?? "");
  const [repo, setRepo] = useState(task === null ? (repos.length === 1 ? repos[0]!.id : NONE) : (task.repo ?? NONE));
  const [offer, setOffer] = useState(NONE);
  const [after, setAfter] = useState<string[]>(() => [...(task?.after ?? [])]);
  const [now, setNow] = useState(false);
  const [others, setOthers] = useState<TeamTask[]>([]);
  const [busy, setBusy] = useState(false);
  // The person's clone their agent reads now, or null; and whether the words are its own.
  const [preparing, setPreparing] = useState<string | null>(null);
  const [written, setWritten] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Files wait here until the task is made; one that is on the hub already is not sent again.
  const [files, setFiles] = useState<Pending[]>([]);
  const [readying, setReadying] = useState(false);
  const stored = useRef(new Map<string, string>());
  const addFiles = async (picked: File[]) => {
    if (busy || readying || picked.length === 0) return;
    setReadying(true);
    const { ready, problem: refused } = await readyFiles(picked, MAX_TASK_FILES - files.length);
    setFiles((now) => [...now, ...ready]);
    setProblem(refused);
    setReadying(false);
  };
  const upload = async (): Promise<NewTaskFile[]> => {
    const ids: NewTaskFile[] = [];
    for (const item of files) {
      const id = stored.current.get(item.key) ?? (await hub().upload(channel.id, item.file)).id;
      stored.current.set(item.key, id);
      ids.push({ id });
    }
    return ids;
  };
  // One new task however often the button is pressed: the hub answers the same key with the same task.
  const key = useRef(once());

  useEffect(() => {
    let alive = true;
    // What it can wait for: the channel's tasks that are not done yet.
    void Promise.all([hub().tasks(channel.id, { list: "now" }), hub().tasks(channel.id, { list: "later" })]).then(
      (pages) => alive && setOthers(pages.flatMap((page) => page.items).filter((item) => item.id !== task?.id)),
      () => undefined,
    );
    return () => {
      alive = false;
    };
  }, [channel.id, task?.id]);

  // Said under the field, and no button sends it: a text that was cut without a word would go to the agent as it is.
  const long = lengthOf(title) > MAX_TITLE || lengthOf(text) > MAX_TEXT;
  const ready = hasWords(title) && !long;
  const save = async () => {
    if (busy || !ready) return;
    setBusy(true);
    setProblem(null);
    try {
      if (task === null) {
        onSaved(await hub().addTask(channel.id, { title: title.trim(), text: text.trim(), repo: repo || null, offerTo: offer || null, after, files: await upload(), ...(written ? { writtenBy: "agent" as const } : {}), ...(now ? { shelf: "now" as const } : {}) }, key.current));
      } else {
        const same = after.length === (task.after ?? []).length && after.every((id) => task.after?.includes(id));
        onSaved(await hub().changeTask(task.id, { textVersion: task.text_version, title: title.trim(), text: text.trim(), repo: repo || null, ...(same ? {} : { after }) }));
      }
      onClose();
    } catch (error) {
      // Refused, it may be put right and sent again. With no answer it may be there already: the same key finds it.
      const status = (error as { status?: number }).status ?? 0;
      if (status >= 400 && status < 500) key.current = once();
      setProblem(taskProblem(error));
      setBusy(false);
    }
  };

  const prepare = async () => {
    setProblem(null);
    const folder = likelyFolder(repo, cloneChoice(repo)?.folder, host.folders) ?? (await host.pickFolder());
    if (folder !== null) setPreparing(folder);
  };
  // One key for each part, so a second try after a failure adds only what is missing.
  const partKeys = useRef<string[]>([]);
  const createParts = async (parts: PreparedTask[]) => {
    const its = await upload();
    let first: TeamTask | null = null;
    let last: TeamTask | null = null;
    for (const [at, part] of parts.entries()) {
      partKeys.current[at] ??= once();
      last = await hub().addTask(channel.id, { ...part, ...(at === 0 ? { files: its } : {}), writtenBy: "agent", offerTo: at === 0 ? offer || null : null, after: last === null ? after : [last.id], ...(now ? { shelf: "now" as const } : {}) }, partKeys.current[at]!);
      first ??= last;
    }
    if (first !== null) onSaved(first);
    onClose();
  };

  const field = "flex min-w-0 flex-col gap-1.5 text-xs font-medium";
  // The repository of an older task may have left the channel's list since.
  const known = repo !== NONE && !repos.some((item) => item.id === repo) ? [...repos.map((item) => item.id), repo] : repos.map((item) => item.id);
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-xl">
        <DialogHeader>
          <DialogTitle>{task === null ? t("New task") : t("Edit the task")}</DialogTitle>
          <DialogDescription>{t("The whole team reads this text, and the agent of whoever takes the task starts from it.")}</DialogDescription>
        </DialogHeader>
        {preparing !== null && host.prepare !== null ? (
          <PrepareTask
            asked={{ title: title.trim(), text: text.trim(), repo, repos: repos.map((item) => item.id), goal: channel.goal ?? null }}
            folder={preparing}
            host={host.prepare}
            onWritten={(task) => {
              setTitle(task.title);
              setText(task.text);
              setWritten(true);
              setPreparing(null);
            }}
            onSplit={createParts}
            onBack={() => setPreparing(null)}
          />
        ) : <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogPanel {...(task === null ? takesFiles((picked) => void addFiles(picked)) : {})}>
            <label className={field}>
              {t("Task title")}
              <Input autoFocus aria-invalid={lengthOf(title) > MAX_TITLE} aria-describedby="task-title-room" value={title} onChange={(event) => setTitle(event.currentTarget.value)} />
              <Room id="task-title-room" text={title} limit={MAX_TITLE} />
            </label>
            <label className={field}>
              {t("What to do and when it is done")}
              <Textarea rows={6} aria-invalid={lengthOf(text) > MAX_TEXT} aria-describedby="task-text-room" value={text} onChange={(event) => setText(event.currentTarget.value)} className="font-normal" />
              <Room id="task-text-room" text={text} limit={MAX_TEXT} />
              {hasWords(title) && !hasWords(text) ? <span className="font-normal text-muted-foreground">{t("With no text the agent has only the title to go by.")}</span> : null}
            </label>
            {task === null ? <PendingFiles items={files} busy={busy || readying} onFiles={(picked) => void addFiles(picked)} onRemove={(gone) => { setFiles((now) => now.filter((item) => item.key !== gone)); setProblem(null); }} /> : null}
            <div className="grid grid-cols-3 gap-3 phone:grid-cols-1">
              <div className={field}>
                {t("Repository")}
                <Pick label={t("Repository")} value={repo} onPick={setRepo} options={[{ id: NONE, label: t("Not chosen") }, ...known.map((id) => ({ id, label: repoName(id) }))]} />
              </div>
              {task === null ? (
                <div className={field}>
                  {t("Offer to")}
                  <Pick
                    label={t("Offer to")}
                    value={offer}
                    onPick={setOffer}
                    options={[{ id: NONE, label: t("Whoever takes it") }, ...people.members.map((member) => ({ id: member.account_id, label: member.name, icon: <PersonAvatar profile={people.profiles[member.account_id]} account={member.account_id} name={personName(people, member.account_id)} size={18} /> }))]}
                  />
                </div>
              ) : null}
              <div className={field}>
                {t("After the task")}
                {/* One is picked here; more, set elsewhere, are kept until another is picked. */}
                <Pick
                  label={t("After the task")}
                  value={after.length > 1 ? "many" : (after[0] ?? NONE)}
                  onPick={(id) => id !== "many" && setAfter(id === NONE ? [] : [id])}
                  options={[
                    { id: NONE, label: t("Can start now") },
                    ...(after.length > 1 ? [{ id: "many", label: t("{count} {count:task|tasks}", { count: after.length }) }] : []),
                    ...(after.length === 1 && !others.some((item) => item.id === after[0]) ? [{ id: after[0]!, label: t("Another task") }] : []),
                    ...others.map((item) => ({ id: item.id, label: item.title })),
                  ]}
                />
              </div>
            </div>
            {task === null && offer === NONE ? (
              <label className="flex cursor-pointer items-center gap-2 text-sm">
                <input type="checkbox" checked={now} onChange={(event) => setNow(event.currentTarget.checked)} className="size-4 accent-primary" />
                {t("Do it next, not later")}
              </label>
            ) : null}
            {written ? <p className="text-xs text-muted-foreground">{t("Your agent wrote this. Read it, and change what is not right.")}</p> : null}
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            {task === null && host.prepare !== null ? (
              <Button type="button" variant="outline" className="sm:me-auto" disabled={busy || !ready || repo === NONE} title={repo === NONE ? t("Choose the repository first") : t("Your agent reads the code, asks what is unclear and writes the text")} onClick={() => void prepare()}>
                <SparklesIcon /> {t("Prepare with your agent")}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={busy || readying || !ready}>
              {busy ? <Spinner size="sm" /> : null}
              {task === null ? t("Create task") : t("Save")}
            </Button>
          </DialogFooter>
        </form>}
      </DialogPopup>
    </Dialog>
  );
}
