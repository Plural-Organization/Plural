// Connect a Telegram bot to the sessions on this computer: paste the token from @BotFather, pair
// with the code, then add the bot to a chat and send /link there.
import { CheckIcon, CopyIcon, ExternalLinkIcon, LoaderCircleIcon, SendIcon, UnplugIcon } from "lucide-react";
import { Input, TextField } from "@heroui/react";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { desktop, type TelegramStatus } from "~/platform";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";

export function TelegramMark({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex aspect-square shrink-0 items-center justify-center rounded-full bg-[#2AABEE] text-white", className)}>
      <SendIcon className="size-[55%] -translate-x-[6%] translate-y-[4%] -rotate-12" strokeWidth={2.25} />
    </span>
  );
}

export function useTelegram(): TelegramStatus | null {
  const [status, setStatus] = useState<TelegramStatus | null>(null);
  useEffect(() => {
    void desktop().telegram().then(setStatus);
    return desktop().onTelegram(setStatus);
  }, []);
  return status;
}

function Step({ n, done, current, title, children }: { n: number; done: boolean; current: boolean; title: string; children?: React.ReactNode }) {
  return (
    <li className="flex gap-3" aria-current={current ? "step" : undefined}>
      <span className="flex flex-col items-center">
        <span
          className={cn(
            "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border text-2xs font-semibold",
            done ? "border-success bg-success text-white" : current ? "border-primary text-primary" : "text-muted-foreground",
          )}
        >
          {done ? <CheckIcon className="size-3" /> : n}
          <span className="sr-only">{done ? t("Done") : current ? t("Next step") : t("Later step")}</span>
        </span>
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2 pb-4">
        <p className={cn("text-sm font-medium", done ? "text-muted-foreground" : !current && "text-muted-foreground")}>{t(title)}</p>
        {children}
      </div>
    </li>
  );
}

export function TelegramDialog({ open, onOpenChange, status }: { open: boolean; onOpenChange: (open: boolean) => void; status: TelegramStatus | null }) {
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState<null | "connect" | "disconnect" | "forget">(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const on = status?.state === "on";
  const starting = status?.state === "starting";
  const paired = (status?.owners.length ?? 0) > 0;
  const chats = status?.chats ?? 0;
  const bot = status?.bot ?? null;
  const step = !on ? 1 : !paired ? 2 : 3;

  useEffect(() => {
    if (!open) {
      setProblem(null);
      setForgetting(false);
    }
  }, [open]);

  const work = async (name: "connect" | "disconnect" | "forget", task: () => Promise<unknown>) => {
    setBusy(name);
    setProblem(null);
    try {
      await task();
      return true;
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      return false;
    } finally {
      setBusy(null);
    }
  };

  const copy = (text: string) => {
    void desktop().copy(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup
        className="max-w-md"
        onKeyDownCapture={(event) => {
          // Escape closes this dialog, also when it sits over settings, and leaves settings open.
          if (event.key === "Escape") {
            event.preventDefault();
            onOpenChange(false);
          }
        }}
      >
        <DialogHeader>
          <div className="flex items-center gap-3">
            <TelegramMark className="size-9" />
            <div className="min-w-0">
              <DialogTitle>Telegram</DialogTitle>
              <DialogDescription>{t("Talk to your sessions from Telegram: mention the bot in a group, approve the agent with a tap.")}</DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <DialogPanel>
          {on ? (
            <div className="mb-4 flex items-center gap-2 rounded-xl border bg-card px-3 py-2 text-sm">
              <span className="size-1.5 shrink-0 rounded-full bg-success" />
              <span className="min-w-0 flex-1 truncate">{t("Connected as @{bot}", { bot: bot ?? "" })}</span>
              <Button size="xs" variant="ghost-muted" onClick={() => bot && void desktop().openUrl(`https://t.me/${bot}`)}>
                {t("Open")} <ExternalLinkIcon />
              </Button>
            </div>
          ) : null}
          <ol className="flex flex-col">
            <Step n={1} done={on} current={step === 1} title="Create a bot and paste its token">
              {on ? null : (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {t("In Telegram, open @BotFather, send /newbot and copy the token it gives you. The token stays encrypted in your keychain.")}{" "}
                    <button type="button" className="text-primary hover:underline" onClick={() => void desktop().openUrl("https://t.me/BotFather")}>
                      {t("Open @BotFather")}
                    </button>
                  </p>
                  <form
                    className="flex gap-2"
                    onSubmit={(event) => {
                      event.preventDefault();
                      void work("connect", () => desktop().telegramConnect(token.trim() === "" ? null : token)).then((ok) => ok && setToken(""));
                    }}
                  >
                    <TextField aria-label={t("Bot token")} value={token} onChange={setToken} type="password" className="hero min-w-0 flex-1">
                      <Input autoFocus placeholder={status?.hasToken ? t("Saved token · paste a new one to replace it") : "123456789:AA…"} autoComplete="off" spellCheck={false} className="font-mono text-xs" />
                    </TextField>
                    <Button type="submit" size="sm" disabled={busy !== null || starting || (token.trim() === "" && !status?.hasToken)} aria-busy={busy === "connect" || starting}>
                      {busy === "connect" || starting ? <LoaderCircleIcon className="animate-spin" /> : null}
                      {t("Connect")}
                    </Button>
                  </form>
                  {status?.state === "error" && status.error ? (
                    <p role="alert" className="rounded-lg bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
                      {t("Telegram refused the bot: {reason}", { reason: status.error })}
                    </p>
                  ) : null}
                </>
              )}
            </Step>
            <Step n={2} done={on && paired} current={step === 2} title="Pair with your Telegram account">
              {on && !paired && status?.pairing ? (
                <>
                  <p className="text-xs leading-relaxed text-muted-foreground">{t("Send this to @{bot} in a private chat. Only the owner links chats and answers the agent.", { bot: bot ?? "" })}</p>
                  <div className="flex items-center gap-2">
                    <code className="min-w-0 flex-1 truncate rounded-xl border bg-code px-3 py-2 text-center font-mono text-base tracking-widest">/pair {status.pairing}</code>
                    <Button size="icon-sm" variant="outline" onClick={() => copy(`/pair ${status.pairing}`)} title={t("Copy")} aria-label={t("Copy")}>
                      {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
                    </Button>
                  </div>
                  <Button size="sm" className="self-start" onClick={() => bot && void desktop().openUrl(`https://t.me/${bot}`)}>
                    <SendIcon /> {t("Open @{bot}", { bot: bot ?? "" })}
                  </Button>
                </>
              ) : on && paired ? (
                <p className="text-xs text-muted-foreground">{t("Owner: {names}", { names: status?.owners.join(", ") ?? "" })}</p>
              ) : null}
            </Step>
            <Step n={3} done={on && chats > 0} current={step === 3} title="Add the bot to a chat and send /link">
              {on && paired ? (
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {chats > 0 ? `${t("{count} chats follow a session.", { count: chats })} ` : ""}
                  {t("In a group or a private chat with @{bot}, send /link and pick a session running in this app. Then start a message with “plural” or mention the bot.", { bot: bot ?? "" })}
                </p>
              ) : null}
            </Step>
          </ol>
          {problem ? (
            <p role="alert" className="mb-3 rounded-lg bg-destructive/8 px-3 py-2 text-xs text-destructive-foreground">
              {problem}
            </p>
          ) : null}
          {on || status?.hasToken ? (
            <div className="flex flex-wrap items-center justify-end gap-2 border-t pt-3">
              {forgetting ? (
                <>
                  <span className="me-auto min-w-0 text-xs text-muted-foreground">{t("Forget the token? You will paste it again to reconnect.")}</span>
                  <Button size="sm" variant="ghost-muted" onClick={() => setForgetting(false)}>
                    {t("Keep it")}
                  </Button>
                  <Button size="sm" variant="destructive" disabled={busy !== null} aria-busy={busy === "forget"} onClick={() => void work("forget", () => desktop().telegramForget()).then(() => setForgetting(false))}>
                    {busy === "forget" ? <LoaderCircleIcon className="animate-spin" /> : null}
                    {t("Forget the token")}
                  </Button>
                </>
              ) : (
                <>
                  <Button size="sm" variant="ghost-destructive" className="me-auto" onClick={() => setForgetting(true)}>
                    {t("Forget the token")}
                  </Button>
                  {on ? (
                    <Button size="sm" variant="outline" disabled={busy !== null} aria-busy={busy === "disconnect"} onClick={() => void work("disconnect", () => desktop().telegramDisconnect())}>
                      {busy === "disconnect" ? <LoaderCircleIcon className="animate-spin" /> : <UnplugIcon />} {t("Disconnect")}
                    </Button>
                  ) : null}
                </>
              )}
            </div>
          ) : null}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
