// Chat apps: a Telegram or Discord bot that brings this computer's sessions into a chat. The host keeps the
// list of services and the fields each needs (`GET /v1/bridges`), so a new service shows here without a
// change to this file. A token goes to the daemon and is never sent back.
import type { BridgeProvider } from "@plural/client";
import { Description, Input, Label, TextField } from "@heroui/react";
import { CheckIcon, CopyIcon, ExternalLinkIcon, PlugZapIcon, SendIcon, UserPlusIcon, UsersIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { daemon, reason, shell } from "~/platform";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Outcome, Page, Row, Section, Toggle } from "./SettingsKit";

// The bridge's state moves on its own (connecting, a new owner pressed Start), so the page reads it again.
const REFRESH_MS = 3000;

type Note = { ok: boolean; message: string };

export function ChatApps() {
  const [apps, setApps] = useState<BridgeProvider[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(async () => {
    try {
      setApps(await daemon().bridges());
      setError(null);
    } catch (failed) {
      setError(reason(failed));
    }
  }, []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);
  return (
    <Page title="Chat apps" note="A bot in Telegram or Discord: it writes to you when an agent waits for you, and lets you talk to your sessions from the chat.">
      {error && apps === null ? (
        <Outcome tone="danger">{t("Could not read the chat apps: {reason}", { reason: error })}</Outcome>
      ) : apps === null ? (
        <p role="status" className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <Spinner size="xs" tone="muted" /> {t("Reading the chat apps on this computer…")}
        </p>
      ) : (
        apps.map((app) => <ChatApp key={app.id} app={app} onChanged={load} />)
      )}
    </Page>
  );
}

function StateBadge({ app }: { app: BridgeProvider }) {
  if (!app.configured) return <Badge variant="outline" size="sm">{t("Not set up")}</Badge>;
  if (!app.enabled || app.state === "off") return <Badge variant="outline" size="sm">{t("Off")}</Badge>;
  if (app.state === "running") return <Badge variant="success" size="sm">{t("Connected")}</Badge>;
  if (app.state === "failed") return <Badge variant="error" size="sm">{t("Failed")}</Badge>;
  if (app.state === "idle") return <Badge variant="warning" size="sm">{t("Waiting to start")}</Badge>;
  return <Badge variant="info" size="sm">{t("Connecting…")}</Badge>;
}

function ChatApp({ app, onChanged }: { app: BridgeProvider; onChanged: () => Promise<void> }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<Note | null>(null);
  const [copied, setCopied] = useState(false);
  const typed = Object.fromEntries(Object.entries(drafts).filter(([, value]) => value.trim() !== ""));
  const ready = app.fields.every((field) => !field.required || typed[field.id] !== undefined || app.set.includes(field.id));
  const dirty = Object.keys(typed).length > 0;
  const run = async (id: string, work: () => Promise<string>, after?: () => void) => {
    setBusy(id);
    setNote(null);
    try {
      const message = await work();
      setNote({ ok: true, message });
      after?.();
      await onChanged();
    } catch (failed) {
      setNote({ ok: false, message: reason(failed) });
    } finally {
      setBusy(null);
    }
  };
  const save = () =>
    run(
      "save",
      async () => {
        await daemon().saveBridge(app.id, typed, app.configured ? undefined : true);
        return t("Saved. The bot connects in a few seconds.");
      },
      () => setDrafts({}),
    );
  const test = () => run("test", async () => t("Connected as {bot}. Nothing was saved.", { bot: await daemon().testBridge(app.id, typed) }));
  const toggle = (on: boolean) =>
    run("toggle", async () => {
      await daemon().saveBridge(app.id, {}, on);
      return on ? t("Turned on.") : t("Turned off. The settings stay.");
    });
  const renew = () =>
    run("renew", async () => {
      await daemon().renewPairing(app.id);
      return t("A new code is ready: open the bot below.");
    });
  const unpair = (person: string) =>
    run("unpair", async () => {
      await daemon().removeOwner(app.id, person);
      return t("Removed. Their private chat is unlinked too.");
    });
  const forget = () =>
    run("remove", async () => {
      await daemon().removeBridge(app.id);
      return t("Removed.");
    });
  const pairing = app.configured && app.enabled && app.pairing;
  return (
    <Section title={app.label} aside={<StateBadge app={app} />} note={app.summary || undefined}>
      {app.configured && app.state === "failed" && app.error ? (
        <div className="px-4 py-3">
          <Outcome tone="danger">{heard(app.error)}</Outcome>
        </div>
      ) : null}
      {app.configured && app.state === "idle" ? (
        <div className="px-4 py-3">
          <Outcome tone="muted">{t("Nothing runs the bots yet: start Plural again, or run plural bridge run in a terminal.")}</Outcome>
        </div>
      ) : null}

      {!app.configured && app.steps.length > 0 ? (
        <div className="px-4 py-3.5">
          <ol className="flex list-decimal flex-col gap-1 ps-5 text-xs leading-relaxed text-muted-foreground">
            {app.steps.map((step) => (
              <li key={step}>{t(step)}</li>
            ))}
          </ol>
        </div>
      ) : null}

      <div className="hero flex flex-col gap-3 px-4 py-3.5">
        {app.fields.map((field) => {
          const saved = app.set.includes(field.id);
          return (
            <TextField key={field.id} value={drafts[field.id] ?? ""} onChange={(value) => setDrafts((all) => ({ ...all, [field.id]: value }))} type={field.secret ? "password" : "text"} name={`${app.id}-${field.id}`}>
              <Label>{t(field.label)}</Label>
              <Input
                placeholder={field.secret && saved ? t("Saved · paste a new one to replace it") : (app.values[field.id] ?? field.placeholder)}
                autoComplete="off"
                spellCheck={false}
                className={field.secret ? "font-mono" : undefined}
              />
              {field.help ? <Description>{t(field.help)}</Description> : null}
            </TextField>
          );
        })}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={busy !== null || !ready || (app.configured && !dirty)} aria-busy={busy === "save"} onClick={() => void save()}>
            {busy === "save" ? <Spinner size="xs" /> : <PlugZapIcon />} {app.configured ? t("Save") : t("Save and connect")}
          </Button>
          <Button size="sm" variant="outline" disabled={busy !== null || !ready} aria-busy={busy === "test"} onClick={() => void test()}>
            {busy === "test" ? <Spinner size="xs" /> : null} {t("Test")}
          </Button>
          {app.configured ? (
            <Button size="sm" variant="ghost-muted" className="ms-auto" disabled={busy !== null} aria-busy={busy === "remove"} onClick={() => void forget()}>
              {t("Remove")}
            </Button>
          ) : null}
        </div>
        {note ? <Outcome tone={note.ok ? "success" : "danger"}>{note.message}</Outcome> : null}
      </div>

      {app.configured ? (
        <Row title="On" note="Off keeps the token and the owners.">
          <Toggle on={app.enabled} onChange={(on) => void toggle(on)} label="On" />
        </Row>
      ) : null}

      {pairing ? (
        <Row
          media={<SendIcon className="size-4 text-primary" />}
          title="Make yourself the owner"
          note={
            app.links.autopair && app.links.open ? (
              t("Open the bot and press Start. The code works once, for ten minutes.")
            ) : (
              <span className="flex min-w-0 items-center gap-1">
                {t("Send this to the bot in a private chat:")} <code className="font-mono text-2xs">/pair {app.pairing}</code>
                <button
                  type="button"
                  className="shrink-0 rounded p-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                  aria-label={t("Copy the command")}
                  onClick={() => {
                    void shell().copy(`/pair ${app.pairing}`);
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1400);
                  }}
                >
                  {copied ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
                </button>
              </span>
            )
          }
        >
          {app.links.open ? (
            <Button size="sm" onClick={() => void shell().openUrl(app.links.open)}>
              <ExternalLinkIcon /> {t("Open {app}", { app: app.label })}
            </Button>
          ) : null}
        </Row>
      ) : null}

      {app.configured && app.owners.length > 0 ? (
        <Row
          media={<UsersIcon className="size-4 text-muted-foreground" />}
          title="Owners"
          note="They get alerts in a private chat, link chats with /link and answer the agent's requests."
          footer={
            <ul className="flex flex-col gap-1">
              {app.owners.map((owner) => (
                <li key={owner.id} className="flex items-center gap-2 text-sm">
                  <span className="min-w-0 flex-1 truncate">{owner.name || owner.id}</span>
                  <Button size="sm" variant="ghost-muted" disabled={busy !== null} aria-label={t("Remove {name}", { name: owner.name || owner.id })} onClick={() => void unpair(owner.id)}>
                    <XIcon />
                  </Button>
                </li>
              ))}
            </ul>
          }
        >
          {!pairing && app.enabled ? (
            <Button size="sm" variant="outline" disabled={busy !== null} aria-busy={busy === "renew"} onClick={() => void renew()}>
              {busy === "renew" ? <Spinner size="xs" /> : <UserPlusIcon />} {t("Add another owner")}
            </Button>
          ) : null}
        </Row>
      ) : null}

      {app.configured && app.state === "running" ? (
        <Row title="In a chat" note="Write to the bot in private: it follows the session running here. In a group, add it and send /link to pick a session.">
          {app.links.open && !pairing ? (
            <Button size="sm" variant="outline" onClick={() => void shell().openUrl(app.links.open)}>
              <ExternalLinkIcon /> {t("Open the bot")}
            </Button>
          ) : null}
          {app.links.invite ? (
            <Button size="sm" variant="outline" onClick={() => void shell().openUrl(app.links.invite)}>
              <UsersIcon /> {t("Add to a group")}
            </Button>
          ) : null}
        </Row>
      ) : null}
    </Section>
  );
}
