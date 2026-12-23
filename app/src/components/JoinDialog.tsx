// Joining a session someone else hosts: paste their link, see what it is before going in, and
// pick the name the room will call you. A link already on the clipboard is offered at once.
import { t } from "~/i18n";
import { AppWindowIcon, ArrowRightIcon, ClipboardIcon, GlobeIcon, KeyRoundIcon, LinkIcon, TicketIcon, WifiIcon, XIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { appLink, readLink, type Access, type ReadLink } from "~/lib/joinLink";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { Avatar } from "./chat/Timeline";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";

const ACCESS: Record<Access, { title: string; note: string; icon: typeof TicketIcon }> = {
  invite: { title: "Invite", note: "Lets you straight in", icon: TicketIcon },
  room: { title: "Room link", note: "The host lets you in", icon: LinkIcon },
  pass: { title: "Your pass", note: "Rejoins as you", icon: KeyRoundIcon },
};

export function JoinDialog({
  open,
  onOpenChange,
  name,
  initial = "",
  joinedRooms,
  onJoin,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
  /** A link the page or the app was opened with: shown in the field in place of the clipboard. */
  initial?: string;
  joinedRooms: string[];
  onJoin: (read: ReadLink, name: string) => void;
}) {
  const [text, setText] = useState("");
  const [who, setWho] = useState(name);
  const [fromClipboard, setFromClipboard] = useState(false);
  const [touched, setTouched] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);

  // Each time it opens, or a link is opened over it: start clean, and take a Plural link from the clipboard if there is one.
  useEffect(() => {
    if (!open) return;
    setText("");
    setTouched(false);
    setFromClipboard(false);
    if (initial !== "") {
      setText(initial);
      return;
    }
    void shell()
      .paste()
      .then((clip) => {
        try {
          readLink(clip, window.location.protocol);
          setText(clip.trim());
          setFromClipboard(true);
        } catch {
          // Not a link; the field stays empty.
        }
      })
      .catch(() => undefined);
  }, [open, initial]);

  // The account's name can come in while the form is open; what was typed stays.
  useEffect(() => {
    if (open) setWho((current) => current || name);
  }, [open, name]);

  const read = useMemo<{ ok: ReadLink } | { error: string } | null>(() => {
    if (text.trim() === "") return null;
    try {
      return { ok: readLink(text, window.location.protocol) };
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) };
    }
  }, [text]);

  const ready = read !== null && "ok" in read && who.trim() !== "";
  const already = read !== null && "ok" in read && joinedRooms.includes(read.ok.link.room);
  const join = () => {
    if (!ready) return;
    onJoin(read.ok, who.trim().slice(0, 40));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("Join a session")}</DialogTitle>
          <DialogDescription>{t("Paste the link the host sent you. You prompt the same agent and see the same work.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <form
            className="flex flex-col gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              join();
            }}
          >
            <div className="flex items-baseline justify-between">
              <label htmlFor="join-link" className="text-xs font-medium text-foreground">
                {t("Invite link")}
              </label>
              {fromClipboard ? (
                <span className="join-chip inline-flex items-center gap-1 text-2xs text-muted-foreground">
                  <ClipboardIcon className="size-3" /> {t("From your clipboard")}
                </span>
              ) : null}
            </div>
            <div
              className={cn(
                "relative rounded-xl bg-background ring-1 ring-input transition-[box-shadow,background-color] duration-200 focus-within:ring-2 focus-within:ring-ring",
                touched && read !== null && "error" in read && "ring-destructive-foreground/60 focus-within:ring-destructive-foreground/60",
              )}
            >
              <textarea
                id="join-link"
                ref={field}
                autoFocus
                rows={2}
                spellCheck={false}
                value={text}
                onChange={(event) => {
                  setText(event.target.value);
                  setFromClipboard(false);
                }}
                onBlur={() => setTouched(true)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) {
                    event.preventDefault();
                    setTouched(true);
                    join();
                  }
                }}
                placeholder="wss://relay.plrl.host/r_…?invite=…"
                className="block w-full resize-none bg-transparent px-3 py-2.5 pe-9 font-mono text-xs leading-relaxed break-all text-foreground outline-none placeholder:text-placeholder"
              />
              {text ? (
                <button
                  type="button"
                  title="Clear"
                  onClick={() => {
                    setText("");
                    setFromClipboard(false);
                    field.current?.focus();
                  }}
                  className="absolute end-2 top-2 rounded-md p-1 text-muted-foreground transition hover:bg-accent hover:text-foreground"
                >
                  <XIcon className="size-3.5" />
                </button>
              ) : null}
            </div>
            {touched && read !== null && "error" in read ? <p className="text-xs text-destructive-foreground">{t(read.error)}</p> : <p className="text-2xs text-muted-foreground">{t("Works with wss:// links, plrl.host links and “plural join …”.")}</p>}
          </form>

          {read !== null && "ok" in read ? <Preview read={read.ok} /> : <EmptyPreview />}

          <div className="flex flex-col gap-1.5">
            <label htmlFor="join-name" className="text-xs font-medium text-foreground">
              {t("Your name in the room")}
            </label>
            <div className="flex items-center gap-2.5 rounded-xl bg-background px-3 ring-1 ring-input transition-[box-shadow] duration-200 focus-within:ring-2 focus-within:ring-ring">
              <Avatar name={who || "?"} className="size-5" />
              <input
                id="join-name"
                value={who}
                maxLength={40}
                onChange={(event) => setWho(event.target.value)}
                onKeyDown={(event) => event.key === "Enter" && !event.nativeEvent.isComposing && join()}
                className="h-9 min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-placeholder"
                placeholder={t("How people see you")}
              />
            </div>
          </div>
        </DialogPanel>
        <DialogFooter>
          {shell().kind === "browser" && read !== null && "ok" in read ? (
            // Asks the browser to hand the link to the installed app; with none installed, nothing happens and this page stays.
            <Button variant="ghost" className="me-auto" render={<a href={appLink(text)} />}>
              <AppWindowIcon /> {t("Open in the Plural app")}
            </Button>
          ) : null}
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button disabled={!ready} onClick={join} className="group">
            {already ? t("Open it") : t("Join")}
            <ArrowRightIcon className="transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5" />
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function Preview({ read }: { read: ReadLink }) {
  const access = ACCESS[read.access];
  const Icon = access.icon;
  return (
    <div key={read.link.room} className="join-preview flex min-h-[4.25rem] items-center gap-3 rounded-xl bg-foreground/[0.035] p-3 ring-1 ring-foreground/8">
      <span className="relative">
        <Avatar name={read.link.room} className="size-10" />
        <span className="absolute -end-1 -bottom-1 flex size-5 items-center justify-center rounded-full bg-popover text-foreground ring-2 ring-background">
          <Icon className="size-3" />
        </span>
      </span>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium">
          {t(access.title)} <span className="font-normal text-muted-foreground">· {t(access.note)}</span>
        </p>
        <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
          {read.reach === "relay" ? <GlobeIcon className="size-3 shrink-0" /> : <WifiIcon className="size-3 shrink-0" />}
          <span className="truncate">{read.reach === "relay" ? t("Through {where}", { where: read.where }) : read.reach === "here" ? t("On this computer, {where}", { where: read.where }) : t("On your network, {where}", { where: read.where })}</span>
        </p>
        <p className="mt-0.5 truncate font-mono text-3xs text-muted-foreground">{read.link.room}</p>
      </div>
    </div>
  );
}

/** Before a link reads: says what shows here, in the preview's own footprint so nothing jumps. */
function EmptyPreview() {
  return (
    <div className="flex min-h-[4.25rem] items-center gap-3 rounded-xl border border-dashed border-foreground/10 p-3 text-muted-foreground">
      <span className="flex size-10 shrink-0 items-center justify-center rounded-full bg-foreground/[0.05]">
        <LinkIcon className="size-4" />
      </span>
      <p className="min-w-0 flex-1 text-xs leading-relaxed text-pretty">{t("Paste a link to see whose session it is and what you can do there.")}</p>
    </div>
  );
}
