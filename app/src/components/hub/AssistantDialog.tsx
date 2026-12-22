// Plural in the chat (plan stage 4.1, ADR 0033): owners and admins turn it on and give it the
// organization's model key. The key goes to the hub and is never shown again.
import { useEffect, useState } from "react";
import type { AssistantProvider, OrgAssistant } from "@plural/client";
import { t } from "~/i18n";
import { reason } from "~/platform";
import { hub } from "~/state/hub";
import { Switch } from "../details/CrewTab";
import { LogoMark } from "../LogoMark";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

// The hub asks Anthropic's model below when none is set; OpenAI has no default, so one is required.
const PROVIDERS: { id: AssistantProvider; label: string; model: string; required: boolean }[] = [
  { id: "anthropic", label: "Anthropic", model: "claude-opus-5-5", required: false },
  { id: "openai", label: "OpenAI", model: "gpt-6.3-astra", required: true },
];

export function AssistantDialog({ organization, may, onClose }: { organization: string; may: boolean; onClose: () => void }) {
  const [shown, setShown] = useState<OrgAssistant | null>(null);
  const [enabled, setEnabled] = useState(true);
  const [provider, setProvider] = useState<AssistantProvider>("anthropic");
  const [model, setModel] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    hub()
      .orgAssistant(organization)
      .then((found) => {
        setShown(found);
        setEnabled(found.enabled ?? true);
        setProvider(found.provider ?? "anthropic");
        setModel(found.model ?? "");
      })
      .catch((error: unknown) => setProblem(reason(error)));
  }, [organization]);
  const save = async (change: Parameters<ReturnType<typeof hub>["updateOrgAssistant"]>[1]) => {
    setBusy(true);
    setProblem(null);
    try {
      setShown(await hub().updateOrgAssistant(organization, change));
      setKey("");
    } catch (error) {
      setProblem(reason(error));
    } finally {
      setBusy(false);
    }
  };
  const chosen = PROVIDERS.find((item) => item.id === provider)!;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <span className="flex size-6 items-center justify-center rounded-md bg-foreground text-background">
              <LogoMark className="w-3.5" />
            </span>
            {t("Plural in the chat")}
          </DialogTitle>
          <DialogDescription>{t("Mention @Plural in a channel, a topic or a direct chat, and it answers there from the chat, the team's pages and the channel's connectors.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          {shown === null && problem === null ? <Spinner /> : null}
          {shown !== null ? (
            <>
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm">{t("Answers when mentioned")}</span>
                <Switch on={enabled} disabled={!may || busy} label={t("Answers when mentioned")} onChange={(on) => { setEnabled(on); void save({ enabled: on }); }} />
              </div>
              {enabled && !shown.has_key ? <p className="-mt-2 text-xs text-warning-foreground">{t("It cannot answer until the organization's API key is saved below.")}</p> : null}
              <div className="flex flex-col gap-2">
                <span className="text-xs font-medium">{t("Model")}</span>
                <div className="flex gap-1">
                  {PROVIDERS.map((item) => (
                    <Button key={item.id} size="sm" variant={provider === item.id ? "outline" : "ghost"} className={provider === item.id ? "bg-accent" : undefined} disabled={!may} aria-pressed={provider === item.id} onClick={() => setProvider(item.id)}>
                      {item.label}
                    </Button>
                  ))}
                </div>
                <Input value={model} disabled={!may} placeholder={chosen.required ? t("Required, e.g. {model}", { model: chosen.model }) : t("{model} unless you name one", { model: chosen.model })} maxLength={120} onChange={(event) => setModel(event.target.value)} />
              </div>
              <label className="flex flex-col gap-1 text-xs font-medium">
                {t("The organization's API key")}
                <Input type="password" autoComplete="off" value={key} disabled={!may} placeholder={shown.has_key ? t("Saved; type a new one to replace it") : "sk-…"} onChange={(event) => setKey(event.target.value)} />
                <span className="font-normal text-muted-foreground">{t("It stays on the hub and is never shown again. Every answer is paid from it.")}</span>
              </label>
              {may ? (
                <div className="flex justify-between gap-2">
                  {shown.has_key ? (
                    <Button variant="ghost" disabled={busy} onClick={() => void save({ api_key: "" })}>
                      {t("Remove the key")}
                    </Button>
                  ) : <span />}
                  <Button disabled={busy || (chosen.required && !model.trim())} onClick={() => void save({ provider, model: model.trim() || null, ...(key.trim() ? { api_key: key.trim() } : {}) })}>
                    {busy ? <Spinner size="sm" /> : null} {t("Save")}
                  </Button>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("Owners and admins set up Plural.")}</p>
              )}
            </>
          ) : null}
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
