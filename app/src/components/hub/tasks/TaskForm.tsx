// A new task, or a change to one: what to do and when it is done, where its code is, and to whom it is offered.
import type { HubChannel, TeamTask } from "@plural/client";
import { useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { repoName } from "~/lib/tasks";
import { hub } from "~/state/hub";
import { Button } from "../../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../../ui/dialog";
import { Input } from "../../ui/input";
import { Spinner } from "../../ui/spinner";
import { Textarea } from "../../ui/textarea";
import type { ChatPeople } from "../ChannelChat";
import { PersonAvatar } from "../people";
import { once, personName, Pick, taskProblem } from "./parts";

const NONE = "";

export function TaskForm({ channel, people, task, onSaved, onClose }: {
  channel: HubChannel;
  people: ChatPeople;
  /** The task to change; null for a new one. */
  task: TeamTask | null;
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
  const [problem, setProblem] = useState<string | null>(null);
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

  const save = async () => {
    if (busy || title.trim() === "") return;
    setBusy(true);
    setProblem(null);
    try {
      if (task === null) {
        onSaved(await hub().addTask(channel.id, { title: title.trim(), text: text.trim(), repo: repo || null, offerTo: offer || null, after, ...(now ? { shelf: "now" as const } : {}) }, key.current));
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
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <DialogPanel>
            <label className={field}>
              {t("Task title")}
              <Input autoFocus maxLength={200} value={title} onChange={(event) => setTitle(event.currentTarget.value)} />
            </label>
            <label className={field}>
              {t("What to do and when it is done")}
              <Textarea rows={6} maxLength={8000} value={text} onChange={(event) => setText(event.currentTarget.value)} className="font-normal" />
            </label>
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
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={busy || title.trim() === ""}>
              {busy ? <Spinner size="sm" /> : null}
              {task === null ? t("Create task") : t("Save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
