// The questions an organization asks: make or join one, add a channel, invite people, and share a room
// after saying what that shows (ADR 0025).
import { CheckIcon, ChevronDownIcon, CopyIcon } from "lucide-react";
import { ChannelConnectorsDialog, ConnectorsDialog } from "./hub/HubConnectors";
import { OrgSettings, type SettingsSection } from "./hub/OrgSettings";
import { type SkillsAt, HubSkillsDialog } from "./hub/HubSkillsDialog";
import { AssistantDialog } from "./hub/AssistantDialog";
import { useRef, useState, type ReactNode } from "react";
import type { HubChannel, Organization, OrganizationView, OrgMember } from "@plural/client";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { folderName, reason, shell } from "~/platform";
import { canShare, hub, placesLeft } from "~/state/hub";
import { inviteCode, orgLink } from "~/lib/orgInvite";
import { OrgStudio } from "./hub/OrgStudio";
import { ConfirmDelete } from "./ConfirmDelete";
import { MembersDialog } from "./MembersDialog";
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
  | { kind: "archive-channel"; channel: string; name: string }
  | { kind: "connectors" }
  | { kind: "channel-connectors"; channel: HubChannel; may: boolean }
  | { kind: "skills"; at: SkillsAt }
  | { kind: "assistant"; organization: string; may: boolean }
  | { kind: "settings"; section: SettingsSection };

/** A session this computer keeps that could be shared. */
export interface Shareable {
  room: string;
  title: string;
  folder: string;
  running: boolean;
}

/** As the hub takes a name. */
const NAME_MAX = 80;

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
                <Input autoFocus={index === 0} maxLength={field.key === "name" ? NAME_MAX : 128} value={values[field.key] ?? ""} onChange={(event) => setValues((current) => ({ ...current, [field.key]: event.target.value }))} />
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

/** How long an invite link works, and how many people it lets in. */
const INVITE_DAYS = 7;
const INVITE_USES = 100;

function Invite({ organization, places, limit, paid, onPlan, onClose }: {
  organization: string;
  /** How many more people who share the plan has room for; null: no limit. */
  places: number | null;
  limit: number | null;
  /** On the Team plan, where one more person who shares may be one more to pay for. */
  paid: boolean;
  onPlan: () => void;
  onClose: () => void;
}) {
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  // Who comes in by a link is a guest unless chosen otherwise: a member may be a paid place, given on purpose.
  const [wanted, setWanted] = useState(false);
  const full = places === 0;
  const billingRole = wanted && !full ? "contributor" : "guest";
  // A link for more members than fit would turn the rest away.
  const uses = billingRole === "contributor" ? Math.min(INVITE_USES, places ?? INVITE_USES) : INVITE_USES;
  const link = code === null ? "" : orgLink(code, shell().kind === "desktop" ? null : window.location);
  if (code === null) {
    return (
      <Ask
        title={t("Invite people")}
        description={t("Makes a link that lets whoever opens it into this organization, for {days} days and up to {uses} people. Treat it like a password.", { days: INVITE_DAYS, uses })}
        submit={t("Create invite link")}
        onClose={onClose}
        choice={billingRole}
        onSubmit={async (_, once) => setCode((await hub().createInvite(organization, { billingRole, maxUses: uses, expiresInDays: INVITE_DAYS }, once)).code)}
        extra={
          <div className="flex flex-col gap-3">
            <div role="radiogroup" aria-label={t("Who they will be")} className="grid gap-2 sm:grid-cols-2">
              {([[false, t("Guest"), t("Watches and helps, free")], [true, t("Member"), t("Shares their own sessions")]] as const).map(([as, title, note]) => {
                const on = (billingRole === "contributor") === as;
                return (
                  <button key={title} type="button" role="radio" aria-checked={on} disabled={as && full} onClick={() => setWanted(as)} className={cn("flex flex-col gap-0.5 rounded-xl border px-3.5 py-2.5 text-start transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50", on ? "border-foreground bg-foreground/[0.06]" : "hover:bg-foreground/[0.03]")}>
                    <span className="text-sm font-medium">{title}</span>
                    <span className="text-xs text-pretty text-muted-foreground">{note}</span>
                  </button>
                );
              })}
            </div>
            {full && limit !== null ? <p className="text-xs text-muted-foreground">{t("The plan has room for {limit} members and all are taken. Guests can still be invited.", { limit })} <button type="button" className="underline" onClick={onPlan}>{t("See the plan")}</button></p> : null}
            {paid && billingRole === "contributor" ? <p className="text-xs text-muted-foreground">{t("Each member who joins is added to the subscription.")}</p> : null}
          </div>
        }
      />
    );
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Invite link")}</DialogTitle>
          <DialogDescription>{t("It is shown only now. Send it to your colleagues: it opens Plural and asks them to join.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <code className="block rounded-lg bg-muted px-3 py-2 font-mono text-sm break-all select-all">{link}</code>
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
          <Button
            variant={copied ? "secondary" : "default"}
            aria-live="polite"
            onClick={() =>
              void shell()
                .copy(link)
                .then(() => {
                  setCopied(true);
                  setTimeout(() => setCopied(false), 2000);
                })
            }
          >
            {copied ? <CheckIcon className="text-success" /> : <CopyIcon />} {copied ? t("Copied") : t("Copy")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** An organization's name and logo. */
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
      title={t("Share a session in this channel")}
      blocked={!allowed}
      description={!allowed ? t("You cannot share sessions in {organization} yet. Ask its owner or an admin to make you a member.", { organization: organizationName }) : t("Everyone in {organization}, new members too, will be able to read the whole room, past included: the conversation, diffs and command output, attachments, the board and team chat except private messages. They come in as viewers; writing needs your yes. The agent and your files stay on this computer.", { organization: organizationName })}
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

export function HubDialogs({ ask, name, view, members, channels, sessions, onAsk, onOrganization, onChanged, onLeft, onShare, onPages, onPlan }: {
  ask: HubAsk | null;
  /** What to call this person in an organization they join. */
  name: string;
  /** The organization on screen and who is in it. */
  view: OrganizationView | null;
  members: OrgMember[];
  /** The names of the organization's channels, for the preview of its settings. */
  channels: string[];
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
  /** Opens the organization's pages. */
  onPages: () => void;
  /** The page with this organization's plan. */
  onPlan: () => void;
}) {
  if (ask === null) return null;
  const close = () => onAsk(null);
  // The organization's own settings are sections of one window.
  const section: SettingsSection | null =
    ask.kind === "settings" ? ask.section
    : ask.kind === "members" ? "people"
    : ask.kind === "connectors" ? "connectors"
    : ask.kind === "assistant" ? "plural"
    : ask.kind === "edit-organization" ? "profile"
    : ask.kind === "skills" && ask.at.level === "organization" ? "skills"
    : null;
  if (section !== null) {
    return view === null ? null : (
      <OrgSettings
        view={view}
        members={members}
        channels={channels}
        section={section}
        onSection={(next) => onAsk({ kind: "settings", section: next })}
        onPages={() => { close(); onPages(); }}
        onPlan={() => { close(); onPlan(); }}
        onInvite={() => onAsk({ kind: "invite", organization: view.organization.id })}
        onChanged={onChanged}
        onLeft={() => { close(); onLeft(); }}
        onClose={close}
      />
    );
  }
  if (ask.kind === "invite") {
    return view === null ? null : <Invite organization={ask.organization} places={placesLeft(view.organization, members)} limit={view.organization.entitlements.contributor_limit} paid={view.organization.plan === "team_pro"} onPlan={() => { close(); onPlan(); }} onClose={close} />;
  }
  if (ask.kind === "members") {
    return view === null ? null : <MembersDialog view={view} members={members} onClose={close} onInvite={() => onAsk({ kind: "invite", organization: view.organization.id })} onChanged={onChanged} onLeft={() => { close(); onLeft(); }} />;
  }
  if (ask.kind === "edit-organization") {
    if (view === null) return null;
    return <OrgStudio key="edit-organization" organization={view.organization} owner={view.me.role === "owner"} members={members} channels={channels} onSaved={onChanged} onDeleted={() => { close(); onLeft(); }} onClose={close} />;
  }
  if (ask.kind === "assistant") {
    return <AssistantDialog organization={ask.organization} may={ask.may} onClose={close} />;
  }
  if (ask.kind === "skills") {
    return <HubSkillsDialog at={ask.at} onClose={close} />;
  }
  if (ask.kind === "connectors") {
    return view === null ? null : <ConnectorsDialog view={view} members={members} onClose={close} />;
  }
  if (ask.kind === "channel-connectors") {
    return view === null ? null : <ChannelConnectorsDialog channel={ask.channel} organization={view.organization.id} may={ask.may} onManage={() => onAsk({ kind: "connectors" })} onClose={close} />;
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
        description={t("The channel and the sessions shared in it leave everyone's list, and it cannot be brought back. The sessions stay on their hosts' computers.")}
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
        description={t("A channel is where a team shares sessions. Everyone in the organization sees it.")}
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
  // Settings opened above, or not at all with no organization on screen.
  if (ask.kind === "settings") return null;
  const switcher = (
    <button type="button" className="self-start text-xs text-muted-foreground underline hover:text-foreground" onClick={() => onAsk({ kind: "add", join: !ask.join })}>
      {ask.join ? t("Create a new organization instead") : t("I have an invite code")}
    </button>
  );
  return ask.join ? (
    <Ask
      key="join"
      title={t("Join an organization")}
      description={t("Paste the invite link or code you were sent.")}
      fields={[{ key: "code", label: t("Invite code") }, { key: "name", label: t("Your name there"), initial: name }]}
      submit={t("Join")}
      extra={switcher}
      onClose={close}
      onSubmit={async (values) => {
        const view = await hub().acceptInvite(inviteCode(values["code"]!), values["name"]!.slice(0, 80));
        onOrganization(view.organization.id);
        close();
      }}
    />
  ) : (
    <Ask
      key="create"
      title={t("New organization")}
      description={t("A space for your team: channels, and the sessions people share in them.")}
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
