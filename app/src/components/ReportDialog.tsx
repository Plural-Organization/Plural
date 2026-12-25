// A problem reported by the person: their words, and the details that help find it, shown in full before they are sent.
import { BugIcon, CheckIcon, CopyIcon, SendIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { lang, t } from "~/i18n";
import { copyText } from "~/lib/clipboard";
import { NOT_SENT, TEXT_MAX } from "~/lib/report-schema";
import { shell, type Account, type Engine } from "~/platform";
import { closeReport, details, unsent, useReport } from "~/state/bugReport";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Spinner } from "./ui/spinner";
import { Textarea } from "./ui/textarea";

function Check({ checked, onChange, children }: { checked: boolean; onChange: (on: boolean) => void; children: string }) {
  return (
    <label className="flex cursor-pointer items-center gap-2 text-sm">
      <input type="checkbox" className="size-4 accent-primary" checked={checked} onChange={(event) => onChange(event.currentTarget.checked)} />
      {children}
    </label>
  );
}

function Form({ about }: { about: string }) {
  const [text, setText] = useState(unsent.text);
  const [withDetails, setWithDetails] = useState(true);
  const [answerable, setAnswerable] = useState(false);
  const [phase, setPhase] = useState<"writing" | "sending" | "sent">("writing");
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    unsent.text = phase === "sent" ? "" : text;
  });
  const [copied, setCopied] = useState(false);
  const [found, setFound] = useState<{ engine: Engine | null; account: Account | null }>({ engine: null, account: null });
  useEffect(() => {
    let alive = true;
    shell()
      .engine()
      .then((next) => alive && setFound(next), () => undefined);
    return () => {
      alive = false;
    };
  }, []);
  const attached = useMemo(
    () => details({ about, version: __PLURAL_APP_VERSION__, kind: shell().kind, system: navigator.platform, lang: lang(), size: `${window.innerWidth}×${window.innerHeight}`, online: navigator.onLine, ...found }),
    [about, found],
  );
  const email = found.account?.linked ? found.account.email : null;
  const send = async () => {
    setPhase("sending");
    setProblem(null);
    const answer = await shell()
      .sendReport({ text: text.trim(), details: withDetails ? attached : "", contact: answerable ? email : null })
      .catch(() => ({ ok: false as const, message: NOT_SENT }));
    if (!answer.ok) setProblem(t(answer.message));
    setPhase(answer.ok ? "sent" : "writing");
  };
  if (phase === "sent")
    return (
      <>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CheckIcon className="size-5 text-success" /> {t("Thank you, the report is sent")}
          </DialogTitle>
          <DialogDescription>{answerable && email !== null ? t("If we have a question, we write to {email}.", { email }) : t("It helps us fix it.")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button autoFocus onClick={closeReport}>
            {t("Close")}
          </Button>
        </DialogFooter>
      </>
    );
  const ready = text.trim() !== "" || (about !== "" && withDetails);
  return (
    <>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          <BugIcon className="size-5" /> {t("Report a problem")}
        </DialogTitle>
        <DialogDescription>{t("It goes to the people who make Plural.")}</DialogDescription>
      </DialogHeader>
      <DialogPanel className="space-y-3">
        {about !== "" ? <p className="rounded-lg border border-destructive/30 bg-error-surface px-3 py-2 text-xs break-words text-destructive-foreground">{t(about)}</p> : null}
        <Textarea autoFocus rows={4} maxLength={TEXT_MAX} aria-label={t("What happened?")} placeholder={t("What did you do, and what went wrong?")} value={text} onChange={(event) => setText(event.currentTarget.value)} />
        <Check checked={withDetails} onChange={setWithDetails}>
          {t("Send the details below")}
        </Check>
        {withDetails ? <pre className="max-h-40 overflow-auto rounded-lg border bg-code px-3 py-2 font-mono text-2xs whitespace-pre-wrap text-muted-foreground">{attached}</pre> : null}
        {email !== null ? (
          <Check checked={answerable} onChange={setAnswerable}>
            {t("You can write to me at {email}", { email })}
          </Check>
        ) : null}
        <p className="text-2xs text-pretty text-muted-foreground">{t("Your messages, code and files are not in it. Links, paths and keys are taken out of the errors.")}</p>
        {problem !== null ? (
          <p role="alert" className="text-xs text-destructive-foreground">
            {problem}
          </p>
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost-muted" className="me-auto" onClick={() => void copyText([text.trim(), withDetails ? attached : ""].filter(Boolean).join("\n\n")).then(() => setCopied(true))}>
          {copied ? <CheckIcon /> : <CopyIcon />} {copied ? t("Copied") : t("Copy")}
        </Button>
        <Button disabled={!ready || phase === "sending"} onClick={() => void send()}>
          {phase === "sending" ? <Spinner size="xs" /> : <SendIcon />} {t("Send")}
        </Button>
      </DialogFooter>
    </>
  );
}

export function ReportDialog() {
  const about = useReport();
  // Kept while the dialog fades out.
  const last = useRef("");
  if (about !== null) last.current = about;
  return (
    <Dialog open={about !== null} onOpenChange={(next) => !next && closeReport()}>
      <DialogPopup className="max-w-lg" layer="z-[140]">
        <Form about={last.current} />
      </DialogPopup>
    </Dialog>
  );
}
