// Choose the AI the agent runs on: agent apps signed in with their own account, API keys, or a
// model on this computer. Every provider Plural knows, with its mark and what it still needs.
import { Alert, Chip, Description, Input, Label, ListBox, SearchField, Select, Tabs, TextField, type Key } from "@heroui/react";
import { ChevronRightIcon, DownloadIcon, LogInIcon, PlayIcon } from "lucide-react";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { useMemo, useState } from "react";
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
  needs_server: "text-destructive",
};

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
        .sort((a, b) => Number(b.readiness.state === "ready") - Number(a.readiness.state === "ready")),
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
                <Tabs.Tab key={item.id} id={item.id} className="min-w-0 flex-1">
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
            const ready = item.readiness.state === "ready";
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
                  <span className={cn("mt-0.5 flex items-center gap-1.5 truncate text-xs leading-tight", TONE[current ? "current" : item.readiness.state] ?? "text-muted-foreground")}>
                    {current || ready ? <span className="provider-dot size-1.5 shrink-0 rounded-full bg-current" aria-hidden /> : null}
                    <span className="truncate">{current ? t("In use") : t((STATE[item.readiness.state] ?? { label: item.readiness.state.replace(/_/g, " ") }).label)}</span>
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
  const [model, setModel] = useState(preset.saved?.model || preset.models[0] || "");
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

  const modelChanged = model !== (preset.saved?.model || preset.models[0] || "");
  const typed = preset.needsKey ? key.trim() : "";
  const useIt = async () => {
    // A key is saved once it answered: a mistyped one does not take the place of one that works.
    const tested = await act("use", () => agent.test(catalog, preset, model || null, typed), false);
    if (!tested) return;
    if (typed !== "") {
      const saved = await act("key", () => agent.key(preset.id, typed), false);
      if (!saved) return;
      setKey("");
    }
    const used = await act("use", () => agent.use(catalog, preset, model || null));
    if (used) setResult({ ok: true, message: current ? t("Saved. New sessions use {model}.", { model: model || preset.label }) : t("{name} answers. It is now the agent for new sessions.", { name: preset.label }) });
  };
  const primaryBusy = busy === "use" || busy === "key";

  return (
    <div className="provider-panel hero order-first flex h-fit min-w-0 flex-col gap-4 rounded-2xl border p-4 @3xl:sticky @3xl:top-0 @3xl:order-none">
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
            <ReadyBadge state={state} />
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

      {preset.needsKey ? (
        <TextField value={key} onChange={setKey} type="password" name={`key-${preset.id}`}>
          <Label>{t("API key")}</Label>
          <Input placeholder={preset.key.set ? t("Saved · paste a new one to replace it") : (preset.keyEnv[0] ?? t("Paste the key"))} autoComplete="off" spellCheck={false} className="font-mono" />
          <Description>{t("Kept on this computer only.")}</Description>
        </TextField>
      ) : null}
      {preset.models.length > 0 ? (
        <Select value={model} onChange={(value) => setModel(String(value as Key))}>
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
          <Button size="sm" variant="outline" disabled={busy !== null} aria-busy={busy === "test"} onClick={() => void act("test", () => agent.test(catalog, preset, model || null, typed), false)}>
            {busy === "test" ? <Spinner size="xs" /> : <PlayIcon />} {t("Test")}
          </Button>
          <Button
            size="sm"
            className="gel-button"
            disabled={busy !== null || (preset.needsKey && !preset.key.set && key.trim() === "") || (current && !modelChanged && key.trim() === "")}
            aria-busy={primaryBusy}
            onClick={() => void useIt()}
          >
            {primaryBusy ? <Spinner size="xs" /> : null}
            {current ? t("Save") : t("Use {name}", { name: preset.label })}
          </Button>
        </span>
      </div>
    </div>
  );
}
