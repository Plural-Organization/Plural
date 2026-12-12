// Skills on the hub (plan stage 3.4, ADR 0031): SKILL.md files the organization, a channel or a room
// keeps for its agents. A room gets all three; its owner turns off what it inherits.
import { ArrowLeftIcon, BookMarkedIcon, Building2Icon, HashIcon, MonitorIcon, PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { ListSkeleton } from "../ui/skeleton";
import { useCallback, useEffect, useState } from "react";
import type { HubChannel, RoomSkills, SharedRoom, HubSkill } from "@plural/client";
import { t } from "~/i18n";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { Switch } from "../details/CrewTab";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

export type SkillsAt =
  | { level: "organization"; organization: string; may: boolean }
  | { level: "channel"; channel: HubChannel; may: boolean }
  | { level: "room"; room: SharedRoom; may: boolean };

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

function LevelIcon({ skill }: { skill: HubSkill }) {
  const Icon = skill.level === "organization" ? Building2Icon : skill.level === "channel" ? HashIcon : MonitorIcon;
  const label = skill.level === "organization" ? t("Organization") : skill.level === "channel" ? t("Channel") : t("This session");
  return (
    <span title={label} className="flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
      <Icon className="size-3.5" />
    </span>
  );
}

/** Writes a new skill, or changes one. */
function Editor({ skill, onSave, onBack }: { skill: HubSkill | null; onSave: (draft: { name: string; description: string; body: string }) => Promise<void>; onBack: () => void }) {
  const [name, setName] = useState(skill?.name ?? "");
  const [description, setDescription] = useState(skill?.description ?? "");
  const [body, setBody] = useState(skill?.body ?? "");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await onSave({ name: name.trim(), description: description.trim(), body });
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-3">
      <button type="button" onClick={onBack} className="flex items-center gap-1 self-start text-xs text-muted-foreground hover:text-foreground">
        <ArrowLeftIcon className="size-3.5" /> {t("Back")}
      </button>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t("Name")}
        <Input value={name} disabled={skill !== null} maxLength={64} placeholder="deploy" onChange={(event) => setName(event.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t("When to use it")}
        <Input value={description} maxLength={400} placeholder={t("Deploying a service to staging or production")} onChange={(event) => setDescription(event.target.value)} />
      </label>
      <label className="flex flex-col gap-1 text-xs font-medium">
        {t("Instructions")}
        <Textarea rows={10} value={body} className="font-mono text-xs" placeholder={t("Steps, rules and commands the agent follows, in Markdown.")} onChange={(event) => setBody(event.target.value)} />
      </label>
      {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
      <Button className="self-end" disabled={busy || !NAME.test(name.trim()) || !description.trim() || !body.trim()} onClick={() => void save()}>
        {busy ? <Spinner size="sm" /> : null} {skill === null ? t("Add") : t("Save")}
      </Button>
    </div>
  );
}

/** The skills of one level; for a room, what it inherits too. */
export function HubSkillsDialog({ at, onClose }: { at: SkillsAt; onClose: () => void }) {
  const [own, setOwn] = useState<HubSkill[] | null>(null);
  const [room, setRoom] = useState<RoomSkills | null>(null);
  const [editing, setEditing] = useState<HubSkill | "new" | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      const api = hub();
      if (at.level === "organization") setOwn([...(await api.orgSkills(at.organization)).items]);
      else if (at.level === "channel") setOwn([...(await api.channelSkills(at.channel.id)).items]);
      else {
        const resolved = await api.roomSkills(at.room.channel_id, at.room.id);
        setRoom(resolved);
        setOwn(resolved.skills.filter((skill) => skill.level === "room"));
      }
    } catch (error) {
      setProblem(reason(error));
    }
  }, [at]);
  useEffect(() => {
    void load();
  }, [load]);
  const add = async (draft: { name: string; description: string; body: string }) => {
    const api = hub();
    if (at.level === "organization") await api.addOrgSkill(at.organization, draft);
    else if (at.level === "channel") await api.addChannelSkill(at.channel.id, draft);
    else await api.addRoomSkill(at.room.channel_id, at.room.id, draft);
    setEditing(null);
    await load();
  };
  const change = async (skill: HubSkill, draft: { description: string; body: string }) => {
    await hub().updateSkill(skill.id, { description: draft.description, body: draft.body });
    setEditing(null);
    await load();
  };
  const act = async (id: string, work: () => Promise<unknown>) => {
    setBusy(id);
    setProblem(null);
    try {
      await work();
      await load();
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(null);
    }
  };
  const inherited = room === null ? [] : [...room.skills.filter((skill) => skill.level !== "room"), ...room.off].sort((a, b) => (a.level === b.level ? a.name.localeCompare(b.name) : a.level === "organization" ? -1 : 1));
  const offIds = new Set(room?.off.map((skill) => skill.id) ?? []);
  const where = at.level === "organization" ? t("Organization") : at.level === "channel" ? `#${at.channel.name}` : (at.room.title ?? t("New session"));
  const row = (skill: HubSkill, actions: React.ReactNode) => (
    <li key={skill.id} className="flex items-center gap-3 py-2">
      <LevelIcon skill={skill} />
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-sm">{skill.name}</p>
        <p className="truncate text-2xs text-muted-foreground">{skill.description}</p>
      </div>
      {busy === skill.id ? <Spinner size="sm" /> : actions}
    </li>
  );
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BookMarkedIcon className="size-4 text-muted-foreground" /> {t("Skills")} · {where}
          </DialogTitle>
          <DialogDescription>
            {at.level === "organization"
              ? t("Every session in the organization gets these. A channel's or a session's own skill of the same name replaces one.")
              : at.level === "channel"
                ? t("Every session in this channel gets these, on top of the organization's.")
                : t("This session gets the organization's and the channel's skills and its own. Turn off what it should not use.")}
          </DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex min-h-64 flex-col gap-3">
          {editing !== null ? (
            <Editor
              skill={editing === "new" ? null : editing}
              onSave={(draft) => (editing === "new" ? add(draft) : change(editing, draft))}
              onBack={() => setEditing(null)}
            />
          ) : (
            <>
              {own === null && problem === null ? <ListSkeleton rows={3} /> : null}
              {at.level === "room" && inherited.length > 0 ? (
                <section>
                  <h3 className="text-xs font-medium text-muted-foreground">{t("Inherited")}</h3>
                  <ul className="divide-y">
                    {inherited.map((skill) =>
                      row(
                        skill,
                        <Switch
                          on={!offIds.has(skill.id)}
                          disabled={!at.may}
                          label={skill.name}
                          onChange={(on) => void act(skill.id, () => (on ? hub().turnOnSkill(at.room.channel_id, at.room.id, skill.id) : hub().turnOffSkill(at.room.channel_id, at.room.id, skill.id)))}
                        />,
                      ),
                    )}
                  </ul>
                </section>
              ) : null}
              <section>
                {at.level === "room" ? <h3 className="text-xs font-medium text-muted-foreground">{t("This session's own")}</h3> : null}
                <ul className="divide-y">
                  {(own ?? []).map((skill) =>
                    row(
                      skill,
                      at.may ? (
                        <div className="flex">
                          <Button size="icon-sm" variant="ghost" title={t("Edit")} aria-label={t("Edit")} onClick={() => setEditing(skill)}>
                            <PencilIcon />
                          </Button>
                          <Button size="icon-sm" variant="ghost" title={t("Remove")} aria-label={t("Remove")} onClick={() => void act(skill.id, () => hub().removeSkill(skill.id))}>
                            <Trash2Icon />
                          </Button>
                        </div>
                      ) : null,
                    ),
                  )}
                </ul>
                {own !== null && own.length === 0 ? <p className="rounded-lg border border-dashed py-4 text-center text-xs text-muted-foreground">{t("No skills here yet")}</p> : null}
              </section>
              {at.may ? (
                <Button variant="outline" className="self-start" onClick={() => setEditing("new")}>
                  <PlusIcon /> {t("Add a skill")}
                </Button>
              ) : (
                <p className="text-xs text-muted-foreground">
                  {at.level === "organization" ? t("Owners and admins add the organization's skills.") : at.level === "channel" ? t("The channel's creator and admins add its skills.") : t("The session's owner decides its skills.")}
                </p>
              )}
            </>
          )}
          {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
        </DialogPanel>
        <DialogFooter>
          <Button data-dialog-close variant="ghost" onClick={onClose}>
            {t("Done")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
