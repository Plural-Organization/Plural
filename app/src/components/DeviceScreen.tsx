// Where the browser lands when `plural login` opens it: the person confirms that the computer in
// front of them is the one asking to use their account. Browser only; the desktop app signs in
// through its own window.
import { CheckIcon, XIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { reason, shell } from "~/platform";
import type { LinkRequest } from "~/shell/accounts";
import { LogoMark } from "./LogoMark";
import { Button } from "./ui/button";
import { Spinner } from "./ui/spinner";

type Who = { status: "loading" } | { status: "out"; error: string | null } | { status: "in"; email: string | null };
type Step = "asking" | "linked" | "refused";

function Card({ children }: { children: ReactNode }) {
  return (
    <main className="flex min-h-svh flex-col items-center justify-center bg-background px-4 py-12 text-foreground">
      <div className="w-full max-w-[26rem]">
        <LogoMark className="mx-auto size-12" />
        <div className="mt-8 rounded-2xl border bg-card p-6 shadow-sm">{children}</div>
      </div>
    </main>
  );
}

export function DeviceScreen({ code }: { code: string }) {
  const [who, setWho] = useState<Who>({ status: "loading" });
  const [request, setRequest] = useState<LinkRequest | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("asking");
  const [busy, setBusy] = useState(false);
  const [loginError, setLoginError] = useState<string | null>(null);

  useEffect(() => shell().onLogin((event) => event.error && setLoginError(event.error)), []);

  useEffect(() => {
    shell()
      .signedIn()
      .then((now) => setWho(now.signedIn ? { status: "in", email: now.email } : { status: "out", error: null }))
      .catch((error: unknown) => setWho({ status: "out", error: reason(error) }));
  }, []);

  const signedIn = who.status === "in";
  useEffect(() => {
    if (!signedIn) return;
    shell()
      .linkRequest(code)
      .then(setRequest)
      .catch((error: unknown) => setProblem(reason(error)));
  }, [signedIn, code]);

  const decide = (approve: boolean) => {
    setBusy(true);
    setProblem(null);
    shell()
      .answerLinkRequest(code, approve)
      .then(() => setStep(approve ? "linked" : "refused"))
      .catch((error: unknown) => setProblem(reason(error)))
      .finally(() => setBusy(false));
  };

  const home = (
    <Button className="mt-5" variant="outline" render={<a href={window.location.pathname} />}>
      {t("Open Plural")}
    </Button>
  );

  if (!shell().can.device) {
    return (
      <Card>
        <h1 className="text-xl font-medium tracking-tight">{t("This page cannot link a computer")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("This build has no Plural sign-in.")}</p>
      </Card>
    );
  }

  if (who.status === "loading") {
    return (
      <Card>
        <Spinner size="lg" tone="muted" />
      </Card>
    );
  }

  if (who.status === "out") {
    const error = loginError ?? who.error;
    return (
      <Card>
        <h1 className="text-xl font-medium tracking-tight">{t("Link this computer")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("Sign in to link the computer that is waiting in your terminal.")}</p>
        {error !== null ? <p role="alert" className="mt-3 text-sm text-destructive-foreground">{error}</p> : null}
        <Button
          className="mt-5 w-full"
          size="lg"
          variant="outline"
          onClick={() =>
            shell()
              .login()
              .catch((error: unknown) => setWho({ status: "out", error: reason(error) }))
          }
        >
          {t("Continue with Google")}
        </Button>
      </Card>
    );
  }

  if (step === "linked") {
    return (
      <Card>
        <p className="flex items-center gap-3 text-sm">
          <CheckIcon className="size-5 shrink-0 text-success" /> {t("Done. This computer is linked, go back to your terminal.")}
        </p>
        {home}
      </Card>
    );
  }

  if (step === "refused") {
    return (
      <Card>
        <p className="flex items-center gap-3 text-sm">
          <XIcon className="size-5 shrink-0 text-muted-foreground" /> {t("Nothing was linked. The terminal stops waiting.")}
        </p>
        {home}
      </Card>
    );
  }

  if (problem !== null && request === null) {
    return (
      <Card>
        <h1 className="text-xl font-medium tracking-tight">{t("This code does not work")}</h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{t("{problem} Run `plural login` again for a new one.", { problem })}</p>
        {home}
      </Card>
    );
  }

  return (
    <Card>
      <h1 className="text-xl font-medium tracking-tight">{t("Link this computer?")}</h1>
      {request === null ? (
        <div className="mt-5">
          <Spinner size="lg" tone="muted" />
        </div>
      ) : (
        <>
          <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
            {t("{name} asks to use your account{email}.", { name: request.name || t("A computer"), email: who.email ? ` (${who.email})` : "" })}
          </p>
          <div className="mt-4 flex items-center justify-between rounded-xl border bg-background px-4 py-3">
            <span className="text-sm text-muted-foreground">{t("The terminal shows")}</span>
            <code className="font-mono text-base tracking-wider">{code.toUpperCase()}</code>
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{t("Link it only if that code is the one in your terminal.")}</p>
          {problem !== null ? <p role="alert" className="mt-3 text-sm text-destructive-foreground">{problem}</p> : null}
          <div className="mt-5 flex gap-2">
            <Button className="flex-1" size="lg" variant="outline" disabled={busy} onClick={() => decide(false)}>
              {t("Cancel")}
            </Button>
            <Button className="flex-1" size="lg" disabled={busy} onClick={() => decide(true)}>
              {t("Link this computer")}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}
