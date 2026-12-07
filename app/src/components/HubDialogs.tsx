// The questions an organization asks: make or join one, add a channel, invite people, and share a room
// after saying what that shows (ADR 0025).
import { ChevronDownIcon, CopyIcon, Trash2Icon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import type { Organization, OrganizationView, OrgMember } from "@plural/client";
import { t } from "~/i18n";
import { logoPicture } from "~/lib/picture";
import { folderName, reason, shell } from "~/platform";
import { canShare, hub, sharingFull } from "~/state/hub";
import { ConfirmDelete } from "./ConfirmDelete";
import { MembersDialog } from "./MembersDialog";
import { OrgFace } from "./OrgRail";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Input } from "./ui/input";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Spinner } from "./ui/spinner";

export type HubAsk =
  | { kind: "add"; join: boolean }
  | { kind: "channel"; organization: string }
  | { kind: "invite"; organization: string }
  | { kind: "share"; channel: string; organizationName: string }
  | { kind: "members" }
  | { kind: "edit-organization" }
  | { kind: "rename-channel"; channel: string; name: string }
  | { kind: "archive-channel"; channel: string; name: string };

/** A session this computer keeps that could be shared. */
export interface Shareable {
  room: string;
  title: string;
  folder: string;
  running: boolean;
}

interface Field {
  key: string;
  label: string;
  initial?: string;
}

/** A dialog that does one thing: it stays up, saying why, until that thing is done. */
function Ask({ title, description, fields = [], submit, danger = false, blocked = false, choice, onSubmit, onClose, extra }: {
  title: string;
  description: string;
  fields?: Field[];
  submit: string;
  /** The thing done cannot be undone from here. */
  danger?: boolean;
  /** It cannot be done by this person; the description says why. */
  blocked?: boolean;
  /** What else is asked for besides the fields, so that changing it is a new ask. */
  choice?: string;
  /** `once` is the same for a repeated ask of the same thing, so the hub makes it once. */
  onSubmit: (values: Record<string, string>, once: string) => Promise<void>;
  onClose: () => void;
  extra?: ReactNode;
}) {
  const [values, setValues] = useState<Record<string, string>>(() => Object.fromEntries(fields.map((field) => [field.key, field.initial ?? ""])));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const once = useRef<{ of: string; key: string } | null>(null);
  const ready = !blocked && fields.every((field) => (values[field.key] ?? "").trim() !== "");
  const run = async () => {
    if (!ready || busy) return;
    const trimmed = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, value.trim()]));
    const of = JSON.stringify([trimmed, choice]);
    if (once.current?.of !== of) once.current = { of, key: crypto.randomUUID() };
    setBusy(true);
    setProblem(null);
    try {
      await onSubmit(trimmed, once.current.key);
    } catch (error) {
      setProblem(t(reason(error)));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <form
          // The popup lays out its panel and footer as a column; the form between them does too.
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void run();
          }}
        >
          <DialogPanel className="flex flex-col gap-3">
            {fields.map((field, index) => (
              <label key={field.key} className="flex flex-col gap-1.5 text-xs font-medium">
                {field.label}
                <Input autoFocus={index === 0} maxLength={128} value={values[field.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />
              </label>
            ))}
            {extra}
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" variant={danger ? "destructive" : "default"} disabled={!ready || busy}>
              {busy ? <Spinner size="sm" /> : null}
              {submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function Invite({ organization, full, limit, onClose }: {
  organization: string;
  /** The plan has no place for one more person who shares. */
  full: boolean;
  limit: number | null;
  onClose: () => void;
}) {
  const [code, setCode] = useState<string | null>(null);
  const [wanted, setWanted] = useState(true);
  const billingRole = wanted && !full ? "contributor" : "guest";
  if (code === null) {
    return (
      <Ask
        title={t("Invite people")}
        description={t("Makes a code that adds whoever enters it to this organization as a member. Treat it like a password.")}
        submit={t("Create invite code")}
        onClose={onClose}
        choice={billingRole}
        onSubmit={async (_, once) => setCode((await hub().createInvite(organization, { billingRole }, once)).code)}
        extra={
          <div className="flex flex-col gap-1.5">
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" className="size-4 accent-primary" checked={billingRole === "contributor"} disabled={full} onChange={(event) => setWanted(event.target.checked)} />
              {t("Can share sessions")}
            </label>
            {full && limit !== null ? <p className="text-xs text-muted-foreground">{t("All {limit} places for people who share are taken. They can still watch and ask to write.", { limit })}</p> : null}
          </div>
        }
      />
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Invite code")}</DialogTitle>
          <DialogDescription>{t("It is shown only now. Send it to your colleague; they add it with the “+” on the left.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <code className="block rounded-lg bg-muted px-3 py-2 font-mono text-sm break-all select-all">{code}</code>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
          <Button onClick={() => void shell().copy(code)}>
            <CopyIcon /> {t("Copy")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** An organization's name and logo. */
function EditOrganization({ organization, owner, onSaved, onDeleted, onClose }: { organization: Organization; owner: boolean; onSaved: () => void; onDeleted: () => void; onClose: () => void }) {
  // `undefined`: left as it is; `null`: taken away.
  const [logo, setLogo] = useState<string | null | undefined>(undefined);
  const [removing, setRemoving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const shown = logo === undefined ? organization.logo : logo;
  if (removing) {
    return (
      <ConfirmDelete
        open
        title={t("Delete {organization}?", { organization: organization.name })}
        description={t("Its channels, chat, topics, context, invites and shared rooms are deleted for everyone in it. Sessions stay on the computers that run them. This cannot be undone.")}
        action={t("Delete organization")}
        typed={organization.name}
        onConfirm={async () => {
          await hub().deleteOrganization(organization.id);
          onDeleted();
        }}
        onClose={() => setRemoving(false)}
      />
    );
  }
  return (
    <Ask
      title={t("Organization settings")}
      description={t("Everyone in it sees the new name and logo.")}
      fields={[{ key: "name", label: t("Name"), initial: organization.name }]}
      submit={t("Save")}
      onClose={onClose}
      onSubmit={async (values) => {
        await hub().updateOrganization(organization.id, { name: values["name"]!, ...(logo === undefined ? {} : { logo }) });
        onSaved();
        onClose();
      }}
      extra={
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-2xl bg-muted text-lg font-semibold">
            <OrgFace name={organization.name} logo={shown} />
          </span>
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" variant="outline" onClick={() => file.current?.click()}>
              {t("Upload logo")}
            </Button>
            {shown ? (
              <Button type="button" size="sm" variant="ghost" onClick={() => setLogo(null)}>
                {t("Remove logo")}
              </Button>
            ) : null}
            {problem !== null ? <p role="alert" className="w-full text-xs text-destructive-foreground">{problem}</p> : null}
          </div>
          {owner ? (
            <Button type="button" size="sm" variant="destructive-outline" className="mt-2 w-full" onClick={() => setRemoving(true)}>
              <Trash2Icon /> {t("Delete organization")}
            </Button>
          ) : null}
          <input
            ref={file}
            type="file"
            accept="image/*"
            className="hidden"
            onChange={async (event) => {
              const picked = event.target.files?.[0];
              event.target.value = "";
              if (!picked) return;
              setProblem(null);
              try {
                setLogo(await logoPicture(picked));
              } catch (error) {
                setProblem(t(reason(error)));
              }
            }}
          />
        </div>
      }
    />
  );
}

/** Shares a new room, or one of this computer's sessions with all it holds, after saying what that shows. */
function Share({ organizationName, allowed, sessions, onShare, onClose }: {
  organizationName: string;
  /** Whether the hub takes rooms from this person: refused ones would only restart the session. */
  allowed: boolean;
  sessions: Shareable[];
  onShare: (session: Shareable | null) => Promise<boolean>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const session = sessions.find((item) => item.room === picked) ?? null;
  const labelled = (item: Shareable) => `${item.title} · ${folderName(item.folder)}`;
  return (
    <Ask
      title={t("Share a room in this channel")}
      blocked={!allowed}
      description={!allowed ? t("You cannot share sessions in {organization} yet. Ask its owner or an admin to allow it in Members.", { organization: organizationName }) : t("Everyone in {organization}, new members too, will be able to read the whole room, past included: the conversation, diffs and command output, attachments, the board and team chat except private messages. They come in as viewers; writing needs your yes. The agent and your files stay on this computer.", { organization: organizationName })}
      submit={session === null ? t("Choose a folder and share") : t("Share this session")}
      onClose={onClose}
      onSubmit={async () => {
        if (await onShare(session)) onClose();
      }}
      extra={
        !allowed || sessions.length === 0 ? null : (
          <div className="flex flex-col gap-1.5 text-xs font-medium">
            {t("What to share")}
            <Menu>
              <MenuTrigger render={<Button type="button" variant="outline" className="justify-between" />}>
                <span className="min-w-0 truncate">{session === null ? t("A new session") : labelled(session)}</span>
                <ChevronDownIcon />
              </MenuTrigger>
              <MenuPopup align="start" className="min-w-(--anchor-width)">
                <MenuItem onClick={() => setPicked(null)}>{t("A new session")}</MenuItem>
                {sessions.map((item) => (
                  <MenuItem key={item.room} onClick={() => setPicked(item.room)}>
                    <span className="max-w-80 truncate">{labelled(item)}</span>
                  </MenuItem>
                ))}
              </MenuPopup>
            </Menu>
            {session === null ? null : (
              <p className="font-normal text-muted-foreground">
                {session.running ? t("The channel shows its title. The session restarts, which stops a turn in progress.") : t("The channel shows its title.")}
              </p>
            )}
          </div>
        )
      }
    />
  );
}

export function HubDialogs({ ask, name, view, members, sessions, onAsk, onOrganization, onChanged, onLeft, onShare }: {
  ask: HubAsk | null;
  /** What to call this person in an organization they join. */
  name: string;
  /** The organization on screen and who is in it. */
  view: OrganizationView | null;
  members: OrgMember[];
  /** The sessions of this computer that no channel here shows. */
  sessions: Shareable[];
  onAsk: (ask: HubAsk | null) => void;
  /** An organization was made or joined. */
  onOrganization: (id: string) => void;
  /** Something in the organization on screen changed. */
  onChanged: () => void;
  /** This person left the organization on screen. */
  onLeft: () => void;
  /** Shares `session` in `channel`, or a new room in a folder asked for; false when none was chosen. */
  onShare: (channel: string, session: Shareable | null) => Promise<boolean>;
}) {
  if (ask === null) return null;
  const close = () => onAsk(null);
  if (ask.kind === "invite") {
    return view === null ? null : <Invite organization={ask.organization} full={sharingFull(view.organization, members)} limit={view.organization.entitlements.contributor_limit} onClose={close} />;
  }
  if (ask.kind === "members") {
    return view === null ? null : <MembersDialog view={view} members={members} onClose={close} onChanged={onChanged} onLeft={() => { close(); onLeft(); }} />;
  }
  if (ask.kind === "edit-organization") {
    if (view === null) return null;
    return <EditOrganization key="edit-organization" organization={view.organization} owner={view.me.role === "owner"} onSaved={onChanged} onDeleted={() => { close(); onLeft(); }} onClose={close} />;
  }
  if (ask.kind === "rename-channel") {
    if (view === null) return null;
    return (
      <Ask
        key="rename-channel"
        title={t("Rename channel")}
        description={t("Everyone in it sees the new name.")}
        fields={[{ key: "name", label: t("Name"), initial: ask.name }]}
        submit={t("Rename")}
        onClose={close}
        onSubmit={async (values) => {
          await hub().updateChannel(view.organization.id, ask.channel, { name: values["name"]! });
          onChanged();
          close();
        }}
      />
    );
  }
  if (ask.kind === "archive-channel") {
    if (view === null) return null;
    return (
      <Ask
        key="archive-channel"
        title={t("Archive #{name}?", { name: ask.name })}
        description={t("The channel and the rooms shared in it leave everyone's list, and it cannot be brought back. The sessions stay on their hosts' computers.")}
        submit={t("Archive channel")}
        danger
        onClose={close}
        onSubmit={async () => {
          await hub().archiveChannel(view.organization.id, ask.channel);
          onChanged();
          close();
        }}
      />
    );
  }
  if (ask.kind === "channel") {
    return (
      <Ask
        key="channel"
        title={t("New channel")}
        description={t("A channel is where a team shares rooms. Everyone in the organization sees it.")}
        fields={[{ key: "name", label: t("Name") }]}
        submit={t("Create")}
        onClose={close}
        onSubmit={async (values, once) => {
          await hub().createChannel(ask.organization, { name: values["name"]! }, once);
          onChanged();
          close();
        }}
      />
    );
  }
  if (ask.kind === "share") {
    return <Share key="share" organizationName={ask.organizationName} allowed={view === null || canShare(view.me)} sessions={sessions} onShare={(session) => onShare(ask.channel, session)} onClose={close} />;
  }
  const switcher = (
    <button type="button" className="self-start text-xs text-muted-foreground underline hover:text-foreground" onClick={() => onAsk({ kind: "add", join: !ask.join })}>
      {ask.join ? t("Create a new organization instead") : t("I have an invite code")}
    </button>
  );
  return ask.join ? (
    <Ask
      key="join"
      title={t("Join an organization")}
      description={t("Paste the invite code you were sent.")}
      fields={[{ key: "code", label: t("Invite code") }, { key: "name", label: t("Your name there"), initial: name }]}
      submit={t("Join")}
      extra={switcher}
      onClose={close}
      onSubmit={async (values) => {
        const view = await hub().acceptInvite(values["code"]!, values["name"]!.slice(0, 80));
        onOrganization(view.organization.id);
        close();
      }}
    />
  ) : (
    <Ask
      key="create"
      title={t("New organization")}
      description={t("A space for your team: channels, and the rooms people share in them.")}
      fields={[{ key: "name", label: t("Name") }]}
      submit={t("Create")}
      extra={switcher}
      onClose={close}
      onSubmit={async (values, once) => {
        const view = await hub().createOrganization(values["name"]!, once);
        onOrganization(view.organization.id);
        close();
      }}
    />
  );
}
