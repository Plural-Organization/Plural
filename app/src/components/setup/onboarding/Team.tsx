// The chapter about a team: what an organization is made of, being in a session together, making an
// organization with its first invite, and the short way in for someone who was invited.
import type { OrganizationView } from "@plural/client";
import { ArrowLeftRightIcon, ArrowUpIcon, BookOpenIcon, CheckIcon, CopyIcon, CreditCardIcon, EyeIcon, LinkIcon, MessageSquareIcon, UsersIcon } from "lucide-react";
import { useRef, useState } from "react";
import { t } from "~/i18n";
import { readLink } from "~/lib/joinLink";
import { invitedBy, orgLink } from "~/lib/orgInvite";
import { FREE } from "~/lib/price";
import { cn } from "~/lib/utils";
import { reason, shell, type Account } from "~/platform";
import { hub } from "~/state/hub";
import { useInvite } from "../../hub/OrgInviteDialog";
import { OrgFace } from "../../OrgRail";
import { Spinner } from "../../ui/spinner";
import { AccountCard } from "../AccountCard";
import { Face, Faces, Glass, MainButton, Pin, Places, QuietButton, Split, Spot } from "./parts";

function Room({ title, who, state, dot }: { title: string; who: string; state: string; dot: string }) {
  return (
    <div className="flex flex-col gap-2.5 rounded-[0.875rem] bg-[#060e12]/75 px-3.5 py-3">
      <p className="truncate text-sm font-semibold">{title}</p>
      <p className="flex items-center gap-2 text-[13px] text-white/80"><Faces letters={who} size={24} /> <span className="ms-0.5 size-2 shrink-0 rounded-full" style={{ background: dot }} /> <span className="truncate">{state}</span></p>
    </div>
  );
}

export function TeamStep({ actions }: { actions: React.ReactNode }) {
  const [at, setAt] = useState<number | null>(null);
  return (
    <Split
      title={t("Your team and its agents in one place")}
      text={t("Everyone has their own agent on their own computer. The place to work is shared.")}
      actions={actions}
      aside={
        <Glass aria-hidden>
          <Spot index={0} at={at} className="flex flex-col gap-4 rounded-[1.75rem] p-5">
            <div className="flex items-center gap-3.5">
              <span className="flex size-11 items-center justify-center rounded-[0.875rem] bg-[#8df0dc] text-lg font-extrabold text-[#04302c]">A</span>
              <span className="min-w-0 flex-1 font-(family-name:--font-display) text-xl font-bold">Acme</span>
              <Faces letters="ALMT" size={32} />
              <Pin>1</Pin>
            </div>
            <div className="grid gap-3.5 sm:grid-cols-2">
              <Spot index={1} at={at} className="flex flex-col gap-2.5 rounded-[1.25rem] bg-white/5 p-4">
                <p className="flex items-center gap-2 text-[15px] font-semibold"><span className="text-[#8df0dc]">#</span> <span className="flex-1">backend</span> <Pin>2</Pin></p>
                <Spot index={2} at={at} className="relative">
                  <Room title={t("Sign-in redirect")} who="AM" state={t("The agent is working")} dot="#46d98a" />
                  <span className="absolute end-2.5 top-2.5"><Pin>3</Pin></span>
                </Spot>
                <Room title={t("Database migration")} who="L" state={t("Waiting for an answer")} dot="#ffc53d" />
              </Spot>
              <div className="flex flex-col gap-2.5 rounded-[1.25rem] border border-white/14 bg-white/5 p-4">
                <p className="flex h-7 items-center gap-2 text-[15px] font-semibold"><span className="text-[#8df0dc]">#</span> design</p>
                <Room title={t("New main page")} who="TL" state={t("The agent is working")} dot="#46d98a" />
                <Room title={t("Menu icons")} who="T" state={t("Done")} dot="#7b8494" />
              </div>
            </div>
            <Spot index={3} at={at} className="flex items-center gap-3.5 rounded-[1.25rem] bg-white/5 p-4">
              <BookOpenIcon className="size-5 shrink-0 text-[#8df0dc]" />
              <span className="flex min-w-0 flex-1 flex-col gap-0.5"><span className="text-[15px] font-semibold">{t("Pages")}</span><span className="truncate text-[13px] text-white/80">{t("How we write code · How we release · Who owns what")}</span></span>
              <Pin>4</Pin>
            </Spot>
          </Spot>
        </Glass>
      }
    >
      <Places
        at={at}
        onAt={setAt}
        places={[
          { title: t("Organization"), note: t("Your team: its people, rules and payment.") },
          { title: t("Channel"), note: t("One subject of work: its chat and its sessions.") },
          { title: t("Session"), note: t("A task done by a person and an agent. The team sees it live.") },
          { title: t("Pages"), note: t("What the team knows. Every agent reads them.") },
        ]}
      />
    </Split>
  );
}

export function LiveStep({ actions }: { actions: React.ReactNode }) {
  const [inside, setInside] = useState(false);
  const [taken, setTaken] = useState(false);
  return (
    <Split
      title={t("Watch, help, take over")}
      text={t("A session in a channel is seen live. You can step in, give the agent a hint, or take the whole task.")}
      actions={actions}
      aside={
        <Glass className="flex min-h-[31rem] flex-col overflow-hidden">
          <div className="flex h-14 shrink-0 items-center gap-2 border-b border-white/10 px-5 text-base font-semibold"><span className="text-[#8df0dc]">#</span> backend <span className="ms-auto text-[13px] font-medium text-white/80">{t("Example")}</span></div>
          <div className="onb-in flex flex-1 flex-col gap-5 p-6">
            <div className="flex gap-3">
              <Face letter="L" size={36} />
              <div className="flex min-w-0 flex-1 flex-col gap-2.5">
                <p className="text-sm font-semibold">Lena</p>
                <p className="text-[15px] leading-snug">{t("I am fixing the sign-in, come and look")}</p>
                <div className="flex flex-col gap-3.5 rounded-[1.125rem] border border-white/18 bg-white/5 p-4">
                  <p className="flex items-center gap-2.5 text-[15px] font-semibold"><span className="size-2.5 rounded-full bg-[#46d98a]" /> <span className="min-w-0 flex-1">{t("Sign-in redirect")}</span> <span className="text-[13px] font-medium text-[#9ff0c4]">{t("Live")}</span></p>
                  <p className="text-sm text-white/80">{t("The agent is editing {file}", { file: "session.ts" })}</p>
                  <div className="flex flex-wrap items-center gap-3">
                    {inside ? <span role="status" className="flex min-h-11 items-center gap-2 text-sm font-semibold text-[#9ff0c4]"><CheckIcon className="size-4" /> {t("You are in: you can write to its agent")}</span> : <MainButton arrow={false} className="min-h-11" onClick={() => setInside(true)}>{t("Step in")}</MainButton>}
                    <Faces letters={inside ? "LMA" : "LM"} size={26} />
                  </div>
                </div>
              </div>
            </div>
            <div className="flex gap-3">
              <Face letter="L" size={36} />
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-3.5 rounded-[1.125rem] border-[1.5px] border-[#8df0dc] bg-[#8df0dc]/10 p-4">
                <ArrowLeftRightIcon className="size-5 shrink-0 text-[#8df0dc]" />
                <span className="flex min-w-0 flex-1 basis-48 flex-col gap-0.5" role="status">
                  <span className="text-[15px] font-semibold">{taken ? t("The session is yours") : t("Lena hands the session to you")}</span>
                  <span className="text-sm text-white/80">{taken ? t("Your agent goes on from the same place.") : t("With all its history. Your agent goes on with it.")}</span>
                </span>
                {taken ? <CheckIcon className="size-5 text-[#9ff0c4]" /> : <MainButton arrow={false} className="min-h-11" onClick={() => setTaken(true)}>{t("Take it")}</MainButton>}
              </div>
            </div>
            <p className="mt-auto flex items-center gap-3 rounded-[1.125rem] border border-white/14 bg-white/[0.03] px-4 py-3 text-[15px] text-white/70"><span className="flex-1">{t("Message #{channel}", { channel: "backend" })}</span> <span className="rounded-full bg-white/14 p-2"><ArrowUpIcon className="size-4" /></span></p>
          </div>
        </Glass>
      }
    >
      <Roles />
    </Split>
  );
}

/** The two ways to be in an organization, and which one is paid for. */
function Roles() {
  const roles = [
    { title: t("Member"), note: t("Runs their own agents and shares sessions with the team."), price: t("part of the plan"), tone: "text-[#ffe0a3]" },
    { title: t("Guest"), note: t("Watches, writes in the chat and helps in others' sessions."), price: t("free"), tone: "text-[#7ff0b2]" },
  ];
  return (
    <div className="flex flex-col gap-2.5">
      {roles.map((role) => (
        <div key={role.title} className="flex flex-col gap-1.5 rounded-[1.125rem] border border-white/14 bg-white/[0.06] px-4 py-3.5">
          <p className="flex items-center justify-between gap-3 text-[15px] font-bold">{role.title} <span className={cn("text-[13px] font-semibold", role.tone)}>{role.price}</span></p>
          <p className="text-sm leading-relaxed text-white/85">{role.note}</p>
        </div>
      ))}
    </div>
  );
}

export function RolePick({ role, onRole }: { role: "contributor" | "guest"; onRole: (role: "contributor" | "guest") => void }) {
  return (
    <div role="radiogroup" aria-label={t("Who they will be")} className="grid gap-2.5 sm:grid-cols-2">
      {([["contributor", t("Member"), t("Shares their own sessions")], ["guest", t("Guest"), t("Watches and helps, free")]] as const).map(([id, title, note]) => (
        <button key={id} type="button" role="radio" aria-checked={role === id} onClick={() => onRole(id)} className={cn("onb-card flex flex-col gap-0.5 rounded-2xl border-[1.5px] px-4 py-3 text-start hover:translate-y-0", role === id ? "border-white bg-white/12" : "border-white/16 bg-white/[0.03]")}>
          <span className="text-[15px] font-semibold">{title}</span>
          <span className="text-[13px] text-white/80">{note}</span>
        </button>
      ))}
    </div>
  );
}

/** How long a first invite works, and how many it lets in: the same as from the organization's own window. */
const INVITE = { maxUses: 100, expiresInDays: 7 };

export function CreateStep({ account, onAccount, organizations, made, onMade, onNext, onBack }: {
  account: Account | null;
  onAccount: () => Promise<void>;
  organizations: readonly OrganizationView[];
  /** The organization made here, kept by the first run so going back does not make another. */
  made: OrganizationView | null;
  onMade: (view: OrganizationView) => void;
  onNext: () => void;
  onBack: () => void;
}) {
  const [name, setName] = useState("");
  const [another, setAnother] = useState(false);
  const [picked, setRole] = useState<"contributor" | "guest" | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // The same ask again after a lost answer is the same organization, not a second one.
  const once = useRef<{ of: string; key: string } | null>(null);
  const keyFor = (of: string) => (once.current?.of === of ? once.current : (once.current = { of, key: crypto.randomUUID() })).key;
  // One they run already can be invited to straight away.
  const own = organizations.filter((view) => view.me.role !== "member");
  const linked = account?.linked === true;
  const view = made ?? (another ? null : (own[0] ?? null));
  // Somewhere they run already a member may be a paid place, given on purpose, as in the organization's own invite window.
  const paid = view?.organization.plan === "team_pro";
  const role = picked ?? (made === null ? "guest" : "contributor");
  const title = name.trim();

  const run = async (work: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setProblem(null);
    try {
      await work();
    } catch (error) {
      setProblem(t(reason(error)));
    } finally {
      setBusy(false);
    }
  };
  const create = () => run(async () => onMade(await hub().createOrganization(title, keyFor(title))));
  const invite = () =>
    run(async () => {
      if (view === null) return;
      const { id } = view.organization;
      const url = links[role] ?? orgLink((await hub().createInvite(id, { billingRole: role, ...INVITE }, keyFor(`${id} ${role}`))).code, shell().kind === "desktop" ? null : window.location);
      setLinks((known) => ({ ...known, [role]: url }));
      await shell().copy(url);
      setCopied(role);
    });

  return (
    <Split
      title={view === null ? t("Set up your team") : t("Now invite people")}
      text={view === null ? t("Name the organization. You can change everything later.") : t("Send the link: it opens Plural and asks them to join.")}
      actions={
        <>
          {linked && view === null ? <MainButton busy={busy} disabled={title === ""} onClick={() => void create()}>{title === "" ? t("Create") : t("Create {name}", { name: title })}</MainButton> : <MainButton onClick={onNext}>{view === null ? t("Later") : t("Next")}</MainButton>}
          {linked && view === null ? <QuietButton onClick={onNext}>{t("Later")}</QuietButton> : null}
          <QuietButton onClick={onBack}>{t("Back")}</QuietButton>
        </>
      }
      note={problem !== null ? <span role="alert" className="text-[#ffb4b4]">{problem}</span> : null}
      aside={
        <Glass className="flex flex-col gap-5 p-6">
          {!linked ? (
            <>
              <p className="text-base font-semibold">{t("First sign in to Plural")}</p>
              <p className="text-sm leading-relaxed text-white/85">{t("An organization belongs to an account, so your team knows it is you.")}</p>
              <AccountCard account={account} onChanged={onAccount} />
            </>
          ) : view === null ? (
            <form
              className="flex items-center gap-5"
              onSubmit={(event) => {
                event.preventDefault();
                if (title !== "" && !busy) void create();
              }}
            >
              <span aria-hidden className="flex size-[4.75rem] shrink-0 items-center justify-center rounded-[1.375rem] bg-[#8df0dc] text-3xl font-extrabold text-[#04302c]">{([...title][0] ?? "A").toUpperCase()}</span>
              <label className="flex min-w-0 flex-1 flex-col gap-2 text-sm text-white/85">
                {t("Name")}
                <input autoFocus value={name} maxLength={128} onChange={(event) => setName(event.target.value)} placeholder="Acme" className="h-13 w-full rounded-[0.875rem] border-[1.5px] border-white/40 bg-black/30 px-4 text-lg font-semibold text-white outline-none placeholder:text-white/45 focus:border-white" />
              </label>
            </form>
          ) : (
            <>
              <div className="flex items-center gap-4">
                <span className="flex size-14 shrink-0 items-center justify-center overflow-hidden rounded-2xl text-xl font-extrabold text-white" style={{ background: view.organization.banner_color }}><OrgFace name={view.organization.name} logo={view.organization.logo} /></span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xl font-bold">{view.organization.name}</span>
                  <span className="flex items-center gap-1.5 text-sm text-[#9ff0c4]"><CheckIcon className="size-4" /> {made === null ? t("You already have it") : t("Created, you are the owner")}</span>
                </span>
                {made === null ? <QuietButton line onClick={() => setAnother(true)}>{t("New one")}</QuietButton> : null}
              </div>
              <RolePick role={role} onRole={(next) => (setRole(next), setCopied(null))} />
              {paid && role === "contributor" ? <p className="text-sm text-[#ffe0a3]">{t("Each member who joins is added to the subscription.")}</p> : null}
              <button type="button" disabled={busy} onClick={() => void invite()} className="onb-line flex min-h-13 cursor-pointer items-center gap-3 rounded-[0.875rem] px-4 text-start text-[15px] font-semibold">
                {busy ? <Spinner size="sm" /> : copied === role ? <CheckIcon className="size-4.5 text-[#7ff0b2]" /> : <LinkIcon className="size-4.5" />}
                <span className="min-w-0 flex-1 py-2 leading-snug" aria-live="polite">{copied === role ? t("Copied. Send it to your team") : t("Copy the invite link")}</span>
                <CopyIcon className="size-4 text-white/70" />
              </button>
              <p className="text-[13px] leading-relaxed text-white/75">{t("Works for {days} days. Treat it like a password.", { days: INVITE.expiresInDays })}</p>
            </>
          )}
        </Glass>
      }
    >
      {/* On a plan without that limit it would be wrong. */}
      {view === null || view.organization.entitlements.contributor_limit !== null ? (
        <p className="flex gap-3 text-[15px] leading-relaxed text-white/90">
          <CreditCardIcon className="mt-0.5 size-5 shrink-0 text-[#8df0dc]" />
          <span>{t("No card needed. Up to {members} members are free, guests are always free.", { members: FREE.members })}</span>
        </p>
      ) : null}
    </Split>
  );
}

/** What a pasted link leads to: an organization's invite, a session, or nothing known. */
function leadsTo(text: string): { organization: string } | { session: string } | null {
  const pasted = text.trim();
  if (pasted === "") return null;
  try {
    const code = invitedBy(new URL(pasted).hash);
    if (code !== "") return { organization: code };
  } catch {
    // Not an address: a code alone, unless it reads as a session's link below.
  }
  try {
    readLink(pasted, window.location.protocol);
    return { session: pasted };
  } catch {
    return /^[\w-]{8,}$/.test(pasted) ? { organization: pasted } : null;
  }
}

export function InviteStep({ code, account, onAccount, name, onJoined, onSession, onHold, onBack }: {
  /** The invite the app was opened with. */
  code: string | null;
  account: Account | null;
  onAccount: () => Promise<void>;
  name: string;
  onJoined: (organization: string) => void;
  onSession: (link: string) => void;
  /** Keeps the invite while signing in takes the page away. */
  onHold: (code: string) => void;
  onBack: () => void;
}) {
  const [text, setText] = useState(code ?? "");
  const target = code !== null && text === code ? { organization: code } : leadsTo(text);
  const linked = account?.linked === true;
  const organization = target !== null && "organization" in target ? target.organization : "";
  const { preview, problem, busy, join } = useInvite(organization, linked, name);
  const enter = async () => {
    if (target !== null && "session" in target) return onSession(target.session);
    const joined = await join();
    if (joined !== null) onJoined(joined);
  };
  const what = [
    { icon: EyeIcon, title: t("Watch sessions live"), who: t("everyone") },
    { icon: MessageSquareIcon, title: t("Write in channels and help"), who: t("everyone") },
    { icon: UsersIcon, title: t("Share your own sessions"), who: t("members only") },
    { icon: ArrowLeftRightIcon, title: t("Take tasks over"), who: t("members only") },
  ];
  return (
    <Split
      title={preview === null ? t("Where are you invited?") : t("You are invited to {organization}", { organization: preview.name })}
      text={preview === null ? t("Paste the link you were sent: to an organization or to a session.") : t("Check that it is the right one and come in.")}
      actions={
        <>
          <MainButton busy={busy} disabled={target === null || (organization !== "" && preview === null)} onClick={() => void enter()}>
            {preview !== null ? (preview.member ? t("Open “{name}”", { name: preview.name }) : t("Join {name}", { name: preview.name })) : target !== null && "session" in target ? t("Open the session") : t("Next")}
          </MainButton>
          <QuietButton onClick={onBack}>{t("Back")}</QuietButton>
        </>
      }
      note={problem !== null ? <span role="alert" className="text-[#ffb4b4]">{problem}</span> : target === null && text.trim() !== "" ? <span role="alert" className="text-[#ffb4b4]">{t("This is not a Plural link. Copy it again from the message.")}</span> : null}
      aside={
        <Glass className="flex flex-col gap-5 p-6">
          <label className="flex flex-col gap-2 text-sm text-white/85">
            {t("Invite link")}
            <span className="flex h-13 items-center gap-3 rounded-[0.875rem] border-[1.5px] border-white/40 bg-black/30 px-4 focus-within:border-white">
              <LinkIcon className="size-4.5 shrink-0" />
              <input autoFocus value={text} onChange={(event) => setText(event.target.value)} spellCheck={false} autoComplete="off" placeholder="https://plrl.host/app/#org=…" className="min-w-0 flex-1 bg-transparent text-[15px] text-white outline-none placeholder:text-white/45" />
              {preview !== null || (target !== null && "session" in target) ? <CheckIcon className="size-4.5 text-[#7ff0b2]" /> : organization !== "" && linked && problem === null ? <Spinner size="sm" /> : null}
            </span>
          </label>
          {organization !== "" && !linked ? (
            <div className="flex flex-col gap-3" onClickCapture={() => onHold(organization)}>
              <p className="text-base font-semibold">{t("Sign in to see the invite")}</p>
              <AccountCard account={account} onChanged={onAccount} />
            </div>
          ) : null}
          {preview !== null ? (
            <div className="flex items-center gap-4">
              <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-[1.25rem] text-2xl font-extrabold text-white" style={{ background: preview.banner_color }}><OrgFace name={preview.name} logo={preview.logo} /></span>
              <span className="min-w-0 flex-1"><span className="block truncate text-2xl font-bold">{preview.name}</span>{preview.description ? <span className="line-clamp-2 text-sm text-white/80">{preview.description}</span> : null}</span>
            </div>
          ) : null}
          <div>
            <p className="pb-2 text-base font-semibold">{t("What you can do there")}</p>
            <ul>
              {what.map((item) => (
                <li key={item.title} className="flex items-center gap-3.5 border-t border-white/10 py-3">
                  <item.icon className="size-5 shrink-0 text-[#8df0dc]" />
                  <span className="min-w-0 flex-1 text-[15px] font-semibold">{item.title}</span>
                  <span className="text-end text-sm text-white/75">{item.who}</span>
                </li>
              ))}
            </ul>
          </div>
        </Glass>
      }
    >
      <p className="flex gap-3 text-[15px] leading-relaxed text-white/90">
        <CreditCardIcon className="mt-0.5 size-5 shrink-0 text-[#7ff0b2]" />
        <span>{t("You pay nothing. The owner of the organization pays for its members.")}</span>
      </p>
    </Split>
  );
}
