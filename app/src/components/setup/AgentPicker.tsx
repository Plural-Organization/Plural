// Choose the AI the agent runs on: agent apps signed in with their own account, API keys, or a
// model on this computer. Every provider Plural knows, with its mark and what it still needs.
import { Alert, Chip, Description, FieldError, Input, Label, ListBox, SearchField, Select, Tabs, TextField, type Key } from "@heroui/react";
import { ChevronRightIcon, DownloadIcon, LogInIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { useMemo, useState } from "react";
import { draftOf, isAddress, isComplete, keyIsElsewhere, keyIsOptional, serverAddress, typesModel } from "~/lib/ownServer";
import { cn } from "~/lib/utils";
import type { Catalog, Preset } from "~/platform";
import { agent, signInCommand } from "~/state/agent";
import { ProviderLogo } from "../ProviderLogo";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { CopyBox } from "./CopyBox";

type Group = "apps" | "keys" | "local";

const GROUPS: { id: Group; label: string; note: string }[] = [
  { id: "apps", label: "Agent apps", note: "Use the subscription you already have: Claude Code, Codex, Gemini and more sign in with their own account." },
  { id: "keys", label: "API keys", note: "Pay per token with a provider's API key. The key stays on this computer." },
  { id: "local", label: "On this computer", note: "A model served on your machine, such as Ollama." },
];

function groupOf(preset: Preset): Group {
  if (preset.connection === "oauth") return "apps";
  if (preset.connection === "local") return "local";
  return "keys";
}

const STATE: Record<string, { label: string; color: "success" | "warning" | "accent" | "danger" | "default" }> = {
  ready: { label: "Ready", color: "success" },
  needs_key: { label: "Needs a key", color: "warning" },
  needs_details: { label: "Not set up", color: "default" },
  needs_install: { label: "Not installed", color: "default" },
  needs_sdk: { label: "Needs its SDK", color: "accent" },
  needs_sign_in: { label: "Sign in", color: "warning" },
  needs_server: { label: "Not running", color: "danger" },
};

// The colour of a card's status line.
const TONE: Record<string, string> = {
  current: "text-primary",
  ready: "text-success",
  needs_key: "text-warning",
  needs_sign_in: "text-warning",
  needs_sdk: "text-muted-foreground",
  needs_install: "text-muted-foreground",
  needs_details: "text-muted-foreground",
  needs_server: "text-destructive",
};

// The engine has all it needs from a provider like "Custom endpoint", but the person has not said where it is yet.
const stateOf = (preset: Preset): string => (preset.readiness.state === "ready" && !isComplete(preset, draftOf(preset)) ? "needs_details" : preset.readiness.state);

export function ReadyBadge({ state }: { state: string }) {
  const look = STATE[state] ?? { label: state.replace(/_/g, " "), color: "default" as const };
  return (
    <Chip size="sm" variant="soft" color={look.color} className="shrink-0">
      <Chip.Label>{t(look.label)}</Chip.Label>
    </Chip>
  );
}

export function AgentPicker({ catalog, onChanged, compact = false }: { catalog: Catalog; onChanged: () => Promise<void>; compact?: boolean }) {
  const [group, setGroup] = useState<Group>(() => groupOf(catalog.presets.find((preset) => preset.id === catalog.current.preset) ?? catalog.presets[0]!));
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string>(catalog.current.preset);
  const list = useMemo(
    () =>
      catalog.presets
        .filter((preset) => preset.id !== "demo" && groupOf(preset) === group)
        .filter((preset) => query.trim() === "" || `${preset.label} ${preset.id} ${preset.hint}`.toLowerCase().includes(query.trim().toLowerCase()))
        .sort((a, b) => Number(stateOf(b) === "ready") - Number(stateOf(a) === "ready")),
    [catalog, group, query],
  );
  const preset = catalog.presets.find((item) => item.id === picked) ?? null;

  return (
    <div className="@container hero min-w-0">
    <div className={cn("grid min-h-0 gap-4", compact ? "grid-cols-1" : "grid-cols-1 @3xl:grid-cols-[minmax(0,1fr)_20rem]")}>
      <div className="flex min-w-0 flex-col gap-3">
        <Tabs selectedKey={group} onSelectionChange={(key: Key) => setGroup(String(key) as Group)}>
          <Tabs.ListContainer>
            <Tabs.List aria-label={t("Kinds of providers")} className="w-full">
              {GROUPS.map((item) => (
                <Tabs.Tab key={item.id} id={item.id} className="min-w-0 flex-auto">
                  <span className="truncate">{t(item.label)}</span>
                  <Tabs.Indicator />
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs.ListContainer>
        </Tabs>
        <p className="text-xs leading-relaxed text-pretty text-muted-foreground">{t(GROUPS.find((item) => item.id === group)?.note ?? "")}</p>
        {group === "keys" ? (
          <SearchField aria-label={t("Search providers")} value={query} onChange={setQuery}>
            <SearchField.Group>
              <SearchField.SearchIcon />
              <SearchField.Input placeholder={t("Search providers")} />
              <SearchField.ClearButton aria-label={t("Clear search")} />
            </SearchField.Group>
          </SearchField>
        ) : null}
        <div role="radiogroup" aria-label={t("Providers")} className="grid min-w-0 grid-cols-[repeat(auto-fill,minmax(13rem,1fr))] gap-2.5">
          {list.map((item) => {
            const current = catalog.current.preset === item.id;
            const state = stateOf(item);
            const ready = state === "ready";
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                aria-checked={picked === item.id}
                onClick={() => setPicked(item.id)}
                title={t(item.hint)}
                className={cn(
                  "provider-card group relative flex min-h-14 min-w-0 items-center gap-3 rounded-2xl border p-2.5 pe-3 text-left outline-none transition-[translate,border-color,box-shadow,background-color] duration-200 ease-out hover:-translate-y-px hover:border-foreground/20 focus-visible:ring-2 focus-visible:ring-ring active:translate-y-0 active:scale-[0.99]",
                  current && "rim-light",
                  picked === item.id && "border-primary/70 ring-2 ring-primary/25",
                )}
              >
                <ProviderLogo id={item.id} label={item.label} size={32} />
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm leading-tight font-medium">{item.label}</span>
                  <span className={cn("mt-0.5 flex items-center gap-1.5 truncate text-xs leading-tight", TONE[current ? "current" : state] ?? "text-muted-foreground")}>
                    {current || ready ? <span className="provider-dot size-1.5 shrink-0 rounded-full bg-current" aria-hidden /> : null}
                    <span className="truncate">{current ? t("In use") : t((STATE[state] ?? { label: state.replace(/_/g, " ") }).label)}</span>
                  </span>
                </span>
                <ChevronRightIcon className={cn("size-4 shrink-0 text-muted-foreground opacity-0 transition-[opacity,translate] duration-200 group-hover:translate-x-0.5 group-hover:opacity-70", picked === item.id && "text-primary opacity-100")} aria-hidden />
              </button>
            );
          })}
          {list.length === 0 ? (
            <p className="col-span-full rounded-xl border border-dashed py-6 text-center text-sm text-muted-foreground">{query.trim() ? t("No provider matches “{query}”.", { query: query.trim() }) : t("None of these on this computer yet.")}</p>
          ) : null}
        </div>
      </div>
      {preset !== null ? <ProviderPanel key={preset.id} preset={preset} catalog={catalog} onChanged={onChanged} /> : null}
    </div>
    </div>
  );
}

function ProviderPanel({ preset, catalog, onChanged }: { preset: Preset; catalog: Catalog; onChanged: () => Promise<void> }) {
  const [key, setKey] = useState("");
  const [draft, setDraft] = useState(() => draftOf(preset));
  const edit = (part: Partial<typeof draft>) => setDraft((now) => ({ ...now, ...part }));
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const tool = catalog.tools.find((item) => item.id === preset.tool) ?? null;
  const current = catalog.current.preset === preset.id;
  const state = preset.readiness.state;

  const act = async (name: string, work: () => Promise<{ ok: boolean; message: string }>, refresh = true) => {
    setBusy(name);
    setResult(null);
    try {
      const outcome = await work();
      setResult(outcome);
      if (refresh) await onChanged();
      return outcome.ok;
    } finally {
      setBusy(null);
    }
  };

  // What Plural cannot do here itself is done in a terminal, with this.
  const byHand = tool === null ? null : !tool.installed ? (tool.canInstall ? null : tool.command) : signInCommand(tool) === null && state !== "ready" ? tool.login : null;

  const { model } = draft;
  const before = draftOf(preset);
  const changed = model.trim() !== before.model || serverAddress(draft.baseUrl) !== before.baseUrl || draft.contextWindow !== before.contextWindow;
  const address = serverAddress(draft.baseUrl);
  // Not while "http://" itself is being typed.
  const badAddress = address !== "" && !isAddress(address) && !/^h(t(t(p(s?(:(\/(\/)?)?)?)?)?)?)?$/i.test(address);
  const optionalKey = keyIsOptional(preset);
  const takesKey = preset.needsKey || optionalKey;
  const keyAgain = keyIsElsewhere(preset, draft);
  const typed = takesKey ? key.trim() : "";
  const complete = isComplete(preset, draft) && (!keyAgain || typed !== "");
  const useIt = async () => {
    // A key is saved once it answered: a mistyped one does not take the place of one that works.
    const tested = await act("use", () => agent.test(catalog, preset, draft, typed), false);
    if (!tested) return;
    if (typed !== "") {
      const saved = await act("key", () => agent.key(preset.id, typed), false);
      if (!saved) return;
      setKey("");
    }
    const used = await act("use", () => agent.use(catalog, preset, draft));
    if (used) edit({ baseUrl: address });
    if (used) setResult({ ok: true, message: current ? t("Saved. New sessions use {model}.", { model: model || preset.label }) : t("{name} answers. It is now the agent for new sessions.", { name: preset.label }) });
  };
  const primaryBusy = busy === "use" || busy === "key";

  return (
    <div className="provider-panel hero order-first flex h-fit min-w-0 flex-col gap-4 rounded-2xl border p-4 @3xl:sticky @3xl:top-0 @3xl:order-none @3xl:max-h-[min(42rem,calc(100dvh-20.5rem))] @3xl:overflow-y-auto @3xl:pb-0">
      <div className="flex min-w-0 items-start gap-3">
        <span className="provider-aura relative shrink-0">
          <ProviderLogo id={preset.id} label={preset.label} size={44} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 font-semibold break-words">{preset.label}</span>
            {current ? (
              <Chip size="sm" variant="soft" color="accent">
                <Chip.Label>{t("In use")}</Chip.Label>
              </Chip>
            ) : null}
            <ReadyBadge state={stateOf(preset)} />
            {preset.key.set ? (
              <Chip size="sm" variant="soft">
                <Chip.Label>{t("Key ····{last4}", { last4: preset.key.last4 ?? "" })}</Chip.Label>
              </Chip>
            ) : null}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-pretty text-muted-foreground">{t(preset.hint)}</p>
        </div>
      </div>
      {preset.readiness.detail && state !== "ready" ? <p className="rounded-lg bg-warning/8 px-3 py-2 text-xs leading-relaxed text-warning-foreground">{heard(preset.readiness.detail)}</p> : null}

      {byHand ? <CopyBox text={byHand} label="Copy the command" /> : null}

      {preset.editableUrl ? (
        <TextField value={draft.baseUrl} onChange={(baseUrl) => edit({ baseUrl })} isInvalid={badAddress} type="url" name={`address-${preset.id}`}>
          <Label>{t("Server address")}</Label>
          <Input placeholder={preset.baseUrl || "https://llm.example.com/v1"} autoComplete="off" spellCheck={false} className="font-mono" />
          <Description>
            {!keyAgain || typed !== ""
              ? t("It usually ends in /v1.")
              : optionalKey
                ? t("The saved key goes only to the old address. Paste the key for this one, or remove it.")
                : t("The saved key goes only to the old address. Paste the key for this one.")}
          </Description>
          <FieldError>{t("Start it with http:// or https://")}</FieldError>
        </TextField>
      ) : null}
      {typesModel(preset) ? (
        <TextField value={model} onChange={(next) => edit({ model: next })} name={`model-${preset.id}`}>
          <Label>{t("Model")}</Label>
          <Input placeholder="qwen3-coder" autoComplete="off" spellCheck={false} maxLength={200} className="font-mono" />
          <Description>{t("Its name, as the server knows it.")}</Description>
        </TextField>
      ) : null}
      {takesKey ? (
        <TextField value={key} onChange={setKey} type="password" name={`key-${preset.id}`}>
          <Label>{t("API key")}</Label>
          <Input placeholder={preset.key.set ? t("Saved · paste a new one to replace it") : (preset.keyEnv[0] ?? t("Paste the key"))} autoComplete="off" spellCheck={false} className="font-mono" />
          <Description>{optionalKey ? t("Only if the server asks for one. Kept on this computer only.") : t("Kept on this computer only.")}</Description>
        </TextField>
      ) : null}
      {optionalKey && preset.key.source === "saved" ? (
        <Button size="sm" variant="ghost-muted" className="self-start" disabled={busy !== null} aria-busy={busy === "forget"} onClick={() => void act("forget", () => agent.forgetKey(preset.id))}>
          {busy === "forget" ? <Spinner size="xs" /> : <Trash2Icon />} {t("Remove the key")}
        </Button>
      ) : null}
      {preset.models.length > 0 ? (
        <Select value={model} onChange={(value) => edit({ model: String(value as Key) })}>
          <Label>{t("Model")}</Label>
          <Select.Trigger>
            <Select.Value />
            <Select.Indicator />
          </Select.Trigger>
          <Select.Popover>
            <ListBox>
              {preset.models.map((item) => (
                <ListBox.Item key={item} id={item} textValue={item}>
                  {item}
                  <ListBox.ItemIndicator />
                </ListBox.Item>
              ))}
            </ListBox>
          </Select.Popover>
        </Select>
      ) : null}
      {preset.contextWindow ? (
        <TextField value={draft.contextWindow} onChange={(next) => edit({ contextWindow: next.replace(/\D/g, "") })} inputMode="numeric" name={`window-${preset.id}`}>
          <Label>{t("Context window, tokens")}</Label>
          <Input placeholder="32768" autoComplete="off" maxLength={12} className="font-mono" />
          <Description>{t("Leave it empty to ask the server.")}</Description>
        </TextField>
      ) : null}
      {/* The buttons and what came of them stay in sight under a panel with many fields. */}
      <div className="flex flex-col gap-4 @3xl:sticky @3xl:bottom-0 @3xl:z-10 @3xl:-mx-4 @3xl:-mt-2 @3xl:bg-card @3xl:px-4 @3xl:pt-2 @3xl:pb-4">
        {result !== null ? (
          <Alert status={result.ok ? "success" : "danger"}>
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description className="break-words">{result.message || (result.ok ? t("Done.") : t("That did not work."))}</Alert.Description>
            </Alert.Content>
          </Alert>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          {tool !== null && !tool.installed ? (
            <Button size="sm" variant="outline" disabled={busy !== null || !tool.canInstall} aria-busy={busy === "install"} onClick={() => void act("install", () => agent.install(tool.id))}>
              {busy === "install" ? <Spinner size="xs" /> : <DownloadIcon />} {t("Install {name}", { name: tool.label })}
            </Button>
          ) : null}
          {tool !== null && tool.installed && signInCommand(tool) !== null ? (
            <Button size="sm" variant="ghost-muted" disabled={busy !== null} aria-busy={busy === "sign"} title={tool.login} onClick={() => void act("sign", () => agent.signIn(tool.id), false)}>
              {busy === "sign" ? <Spinner size="xs" /> : <LogInIcon />} {state === "needs_sign_in" ? t("Sign in") : t("Sign in again")}
            </Button>
          ) : null}
          {state === "needs_sdk" && preset.extra ? (
            <Button size="sm" variant="outline" disabled={busy !== null} aria-busy={busy === "install"} onClick={() => void act("install", () => agent.installExtra(preset.extra!))}>
              {busy === "install" ? <Spinner size="xs" /> : <DownloadIcon />} {t("Install the {name} SDK", { name: preset.extra })}
            </Button>
          ) : null}
          <span className="ms-auto flex flex-wrap items-center justify-end gap-2">
            <Button size="sm" variant="outline" disabled={busy !== null || !complete} aria-busy={busy === "test"} onClick={() => void act("test", () => agent.test(catalog, preset, draft, typed), false)}>
              {busy === "test" ? <Spinner size="xs" /> : <PlayIcon />} {t("Test")}
            </Button>
            <Button
              size="sm"
              className="gel-button"
              disabled={busy !== null || !complete || (preset.needsKey && !preset.key.set && key.trim() === "") || (current && !changed && key.trim() === "")}
              aria-busy={primaryBusy}
              onClick={() => void useIt()}
            >
              {primaryBusy ? <Spinner size="xs" /> : null}
              {current ? t("Save") : t("Use {name}", { name: preset.label })}
            </Button>
          </span>
        </div>
      </div>
    </div>
  );
}
