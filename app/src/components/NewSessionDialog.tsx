// A new session from inside an organization: the project it works in, who sees it and where.
// "Only me" stays on this computer; the rest is shown in a channel.
import type { ForeignSession, HubChannel, RoomVisibility } from "@plural/client";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, EyeOffIcon, FolderIcon, FolderPlusIcon, HashIcon, LockIcon, LockOpenIcon, MonitorIcon, XIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { FOREIGN_AGENTS, foreignAgent } from "~/lib/foreign-agents";
import { foreignFolder } from "~/lib/foreign-folders";
import { cn } from "~/lib/utils";
import { agoPhrase, folderName, reason } from "~/platform";
import { takesAudience } from "~/state/rooms";
import { ContinueFromAgent } from "./ContinueFromAgent";
import { ProviderLogo } from "./ProviderLogo";
import { Button } from "./ui/button";
import { Dialog, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "./ui/menu";
import { Spinner } from "./ui/spinner";

export type Audience = RoomVisibility | "me";

export interface NewSession {
  folder: string;
  /** Null for a session only this person sees. */
  channel: string | null;
  audience: Audience;
  /** Whether the host keeps a private session under the organization; an older one does not. */
  kept: boolean;
  /** Another agent's session it continues ("codex:…"), or null to start empty. */
  resume: string | null;
}

const LAST_FOLDERS = "plural.newSession.folders";

/** The project last used for a channel, so the usual new session is one press of Enter. */
function lastFolders(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem(LAST_FOLDERS) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
}

function rememberLast(place: string, folder: string): void {
  try {
    localStorage.setItem(LAST_FOLDERS, JSON.stringify({ ...lastFolders(), [place]: folder }));
  } catch {
    // Only saves a choice next time.
  }
}

const AUDIENCES: { id: Audience; label: string; note: string; icon: typeof LockIcon }[] = [
  { id: "open", label: "Everyone in the channel", note: "Anyone here can open it", icon: LockOpenIcon },
  { id: "private", label: "Listed, join on request", note: "Others see it and ask to join", icon: LockIcon },
  { id: "hidden", label: "Hidden", note: "Only people you add know it exists", icon: EyeOffIcon },
  { id: "me", label: "Only me", note: "Stays on this computer; the organization never sees it", icon: MonitorIcon },
];

export function NewSessionDialog({ organization, organizationName, channels, channel: asked, folders, mayShare, foreign = null, onLoadForeign, onPickFolder, onCreate, onJoin, onClose }: {
  organization: string;
  organizationName: string;
  channels: HubChannel[];
  /** The channel it was asked for in, if one was. */
  channel: string | null;
  folders: string[];
  /** Whether the hub takes rooms from this person. */
  mayShare: boolean;
  /** Other agents' sessions on this computer, to continue one; null where they cannot be read (a browser). */
  foreign?: readonly ForeignSession[] | null;
  /** All of one folder's, however old. */
  onLoadForeign?: (folder: string) => Promise<ForeignSession[]>;
  onPickFolder: () => Promise<string | null>;
  onCreate: (session: NewSession) => Promise<void>;
  onJoin: () => void;
  onClose: () => void;
}) {
  const shares = mayShare && channels.length > 0;
  const [audience, setAudience] = useState<Audience>(shares ? "open" : "me");
  const [channel, setChannel] = useState(asked ?? channels[0]?.id ?? "");
  const place = audience === "me" ? organization : channel;
  const [picked, setPicked] = useState<string | null>(null);
  // Another agent's session to continue: it works in its own folder.
  const [resume, setResume] = useState<ForeignSession | null>(null);
  const [browsing, setBrowsing] = useState(false);
  const remembered = lastFolders()[place];
  const folder = (resume === null ? null : foreignFolder(resume)) ?? picked ?? (remembered !== undefined && folders.includes(remembered) ? remembered : (folders[0] ?? null));
  const pickFolder = (found: string) => {
    setPicked(found);
    setResume(null);
  };
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // Null until the host has said.
  const [limits, setLimits] = useState<boolean | null>(null);
  useEffect(() => {
    void takesAudience().then(setLimits, () => setLimits(false));
  }, []);

  const may = (id: Audience) => id === "me" || (shares && (id === "open" || limits === true));
  const choose = async () => {
    setProblem(null);
    try {
      const found = await onPickFolder();
      if (found !== null) pickFolder(found);
    } catch (error) {
      setProblem(t(reason(error)));
    }
  };
  const create = async () => {
    if (folder === null || busy || limits === null) return;
    setBusy(true);
    setProblem(null);
    try {
      await onCreate({ folder, channel: audience === "me" ? null : channel, audience, kept: limits, resume: resume?.id ?? null });
      rememberLast(place, folder);
      onClose();
    } catch (error) {
      setProblem(t(reason(error)));
      setBusy(false);
    }
  };
  const current = channels.find((item) => item.id === channel);
  const field = "flex flex-col gap-1.5 text-xs font-medium";
  const select = "w-full justify-between phone:h-11";

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("New session")}</DialogTitle>
        </DialogHeader>
        <form
          className="flex min-h-0 flex-col"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <DialogPanel className="flex flex-col gap-4">
            <div className={field}>
              {t("Project")}
              <Menu>
                <MenuTrigger render={<Button type="button" variant="outline" className={select} />}>
                  <span className="flex min-w-0 items-center gap-2" title={folder ?? undefined}>
                    <FolderIcon />
                    <span className="truncate">{folder === null ? t("Choose a folder") : folderName(folder)}</span>
                  </span>
                  <ChevronDownIcon />
                </MenuTrigger>
                <MenuPopup align="start" className="min-w-(--anchor-width)">
                  {folders.map((item) => (
                    <MenuItem key={item} onClick={() => pickFolder(item)} title={item}>
                      <FolderIcon />
                      <span className="max-w-72 truncate">{folderName(item)}</span>
                      {item === folder ? <CheckIcon className="ms-auto" /> : null}
                    </MenuItem>
                  ))}
                  {folders.length > 0 ? <MenuSeparator /> : null}
                  <MenuItem onClick={() => void choose()}>
                    <FolderPlusIcon /> {t("Choose a folder…")}
                  </MenuItem>
                </MenuPopup>
              </Menu>
              {foreign === null ? null : resume === null ? (
                <button
                  type="button"
                  onClick={() => setBrowsing(true)}
                  className="group flex min-w-0 items-center gap-3 rounded-lg border border-dashed px-3 py-2 text-left font-normal transition-colors outline-none hover:border-foreground/25 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring phone:min-h-11"
                >
                  {/* The agents it reads, overlapping like a stack of avatars. */}
                  <span className="flex shrink-0 -space-x-1.5">
                    {Object.entries(FOREIGN_AGENTS).map(([source, agent]) => (
                      <span key={source} className="rounded-full ring-2 ring-popover">
                        <ProviderLogo id={agent.logo} label={agent.name} size={20} />
                      </span>
                    ))}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm">{t("Continue from another agent")}</span>
                    <span className="block truncate text-2xs text-muted-foreground">
                      {foreign.length > 0 ? t("{count} conversations on this computer, by folder", { count: foreign.length }) : t("Pick up a Claude Code, Codex or pi conversation")}
                    </span>
                  </span>
                  <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground transition group-hover:translate-x-0.5" />
                </button>
              ) : (
                <div className="flex min-w-0 items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 px-3 py-2 font-normal">
                  <ProviderLogo id={foreignAgent(resume.source).logo} label={foreignAgent(resume.source).name} size={24} />
                  <button type="button" onClick={() => setBrowsing(true)} className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" title={t("Pick another")}>
                    <span className="block truncate text-sm" title={resume.title}>{resume.title}</span>
                    <span className="block truncate text-2xs text-muted-foreground">
                      {t("Continues {agent} · {time}", { agent: foreignAgent(resume.source).name, time: agoPhrase(resume.updated_at) })}
                    </span>
                  </button>
                  <Button type="button" size="icon-xs" variant="ghost" aria-label={t("Start empty instead")} title={t("Start empty instead")} onClick={() => setResume(null)}>
                    <XIcon />
                  </Button>
                </div>
              )}
            </div>
            {browsing && foreign !== null && onLoadForeign !== undefined ? (
              <ContinueFromAgent
                sessions={foreign}
                folder={folder}
                load={onLoadForeign}
                onPick={(item) => {
                  setResume(item);
                  setBrowsing(false);
                }}
                onClose={() => setBrowsing(false)}
              />
            ) : null}

            <fieldset className={field}>
              <legend className="mb-1.5">{t("Who sees it")}</legend>
              <div className="flex flex-col gap-1">
                {AUDIENCES.map((item) => (
                  <label
                    key={item.id}
                    className={cn(
                      "flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2 transition-colors has-focus-visible:ring-2 has-focus-visible:ring-ring",
                      audience === item.id ? "border-primary bg-primary/10" : "hover:bg-accent",
                      !may(item.id) && "cursor-default opacity-50 hover:bg-transparent",
                    )}
                  >
                    <input type="radio" name="audience" className="sr-only" checked={audience === item.id} disabled={!may(item.id)} onChange={() => setAudience(item.id)} />
                    <item.icon className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm">{t(item.label)}</span>
                      <span className="block text-2xs font-normal text-muted-foreground">{t(item.note)}</span>
                    </span>
                    {audience === item.id ? <CheckIcon className="size-4 shrink-0 text-primary" /> : null}
                  </label>
                ))}
              </div>
              {!mayShare ? (
                <p className="font-normal text-muted-foreground">{t("You cannot share sessions in {organization} yet. Ask its owner or an admin to allow it in Members.", { organization: organizationName })}</p>
              ) : limits === false ? (
                <p className="font-normal text-muted-foreground">{t("Update Plural on this computer to limit who sees a session, or to keep a private one here.")}</p>
              ) : null}
            </fieldset>

            {audience === "me" ? null : (
              <div className={field}>
                {t("Channel")}
                <Menu>
                  <MenuTrigger render={<Button type="button" variant="outline" className={select} />}>
                    <span className="flex min-w-0 items-center gap-2">
                      <HashIcon />
                      <span className="truncate">{current?.name}</span>
                    </span>
                    <ChevronDownIcon />
                  </MenuTrigger>
                  <MenuPopup align="start" className="min-w-(--anchor-width)">
                    {channels.map((item) => (
                      <MenuItem key={item.id} onClick={() => setChannel(item.id)}>
                        <HashIcon /> {item.name}
                        {item.id === channel ? <CheckIcon className="ms-auto" /> : null}
                      </MenuItem>
                    ))}
                  </MenuPopup>
                </Menu>
                <p className="font-normal text-muted-foreground">{t("Whoever gets in reads the whole session. Writing needs your yes.")}</p>
              </div>
            )}
            {problem !== null ? <p role="alert" className="text-xs text-destructive-foreground">{problem}</p> : null}
          </DialogPanel>
          <DialogFooter>
            <Button type="button" variant="ghost-muted" className="sm:me-auto" disabled={busy} onClick={onJoin}>
              {t("Have a link? Join")}
            </Button>
            <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" autoFocus disabled={folder === null || busy || limits === null}>
              {busy ? <Spinner size="sm" /> : null}
              {resume === null ? t("Create") : t("Continue")}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
