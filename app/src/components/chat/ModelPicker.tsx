// Switch the session's agent from the composer: the providers this computer can run, each with
// its mark, and their models one level in. A choice applies to the running session at once.
import { CheckIcon, ChevronDownIcon, GaugeIcon, Settings2Icon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { EFFORTS, parseAgent } from "~/lib/agentLabel";
import { draftOf, isComplete } from "~/lib/ownServer";
import { cn } from "~/lib/utils";
import { Badge } from "../ui/badge";
import { Tip } from "../ui/tip";
import type { Preset } from "~/platform";
import { useSetupContext } from "~/state/context";
import { setRoomAgent } from "~/state/rooms";
import { ProviderLogo } from "../ProviderLogo";
import { Spinner } from "../ui/spinner";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuSub, MenuSubPopup, MenuSubTrigger, MenuTrigger } from "../ui/menu";

const GROUPS: { id: string; label: string; of: (preset: Preset) => boolean }[] = [
  { id: "apps", label: "Agent apps", of: (preset) => preset.connection === "oauth" },
  { id: "keys", label: "API keys", of: (preset) => preset.connection === "api_key" },
  { id: "local", label: "On this computer", of: (preset) => preset.connection === "local" },
];

export function ModelPicker({ room, agent, disabled, onDone, onSetUp }: { room: string; agent: string; disabled: boolean; onDone: (text: string) => void; onSetUp: () => void }) {
  const setup = useSetupContext();
  const [busy, setBusy] = useState(false);
  const now = parseAgent(agent);
  const presets = (setup?.catalog?.presets ?? []).filter((preset) => preset.readiness.state === "ready" && preset.id !== "demo" && isComplete(preset, draftOf(preset)));
  const current = setup?.catalog?.presets.find((preset) => preset.label === now.label) ?? null;

  const efforts = current?.efforts ?? [];

  const pick = async (preset: Preset, model: string | null, effort: string | null = preset.id === current?.id ? now.effort : null) => {
    setBusy(true);
    try {
      // The catalog is what the choice is made from; without it nothing can be picked here.
      const catalog = setup?.catalog;
      const result = catalog ? await setRoomAgent(room, catalog, preset, model, effort) : { ok: false, error: t("unknown error") };
      // The daemon saved it as this computer's agent; Settings and the next pick read the new one.
      if (result.ok) await setup?.refreshCatalog().catch(() => undefined);
      onDone(result.ok ? t("Now {model}", { model: [preset.label, model, effort ? t(EFFORTS[effort] ?? effort) : null].filter(Boolean).join(" · ") }) : t("Could not switch: {error}", { error: result.error ?? t("unknown error") }));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Menu onOpenChange={(open) => void (open && setup?.refreshCatalog().catch(() => undefined))}>
      <Tip label={disabled ? t("{agent}. The host picks the model.", { agent: agent || t("No agent yet") }) : t("Switch the model for this session")} side="top">
        <MenuTrigger
          disabled={disabled || busy}
          className="inline-flex h-6 max-w-52 min-w-[5.5rem] shrink items-center gap-1.5 rounded-md px-1.5 text-xs text-foreground/85 transition-colors duration-150 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:hover:bg-transparent data-popup-open:bg-accent"
        >
          {busy ? <Spinner size="xs" /> : current ? <ProviderLogo id={current.id} label={current.label} size={16} /> : null}
          <span className="hidden min-w-0 truncate @md/composer:inline">{now.model || now.label || t("Pick a model")}</span>
          {/* A narrow composer drops the vendor prefix: "opus-5-5" still says which model. */}
          <span className="min-w-0 truncate @md/composer:hidden">{now.model ? now.model.replace(/^(claude|gpt|gemini)-/, "") : now.label || t("Pick a model")}</span>
          {now.effort ? <span className="shrink-0 text-muted-foreground">{t(EFFORTS[now.effort] ?? now.effort)}</span> : null}
          {disabled ? null : <ChevronDownIcon className="hidden size-3 shrink-0 text-muted-foreground @md/composer:block" />}
        </MenuTrigger>
      </Tip>
      <MenuPopup align="start" side="top" className="max-h-96 min-w-64">
        {GROUPS.map((group) => {
          const list = presets.filter(group.of);
          if (list.length === 0) return null;
          return (
            <MenuGroup key={group.id}>
              <MenuGroupLabel>{t(group.label)}</MenuGroupLabel>
              {list.map((preset) =>
                preset.models.length > 1 ? (
                  <MenuSub key={preset.id}>
                    <MenuSubTrigger>
                      <ProviderLogo id={preset.id} label={preset.label} size={18} />
                      <span className="flex-1 truncate">{preset.label}</span>
                      {current?.id === preset.id ? <CheckIcon className="size-3.5 text-primary" /> : null}
                    </MenuSubTrigger>
                    <MenuSubPopup className="max-h-80 min-w-52">
                      {preset.models.map((model) => (
                        <MenuItem key={model} onClick={() => void pick(preset, model)}>
                          <span className={cn("flex-1 truncate font-mono text-xs", current?.id === preset.id && now.model === model && "text-primary")}>{model}</span>
                          {preset.newModels?.includes(model) ? <Badge size="sm" variant="info">{t("New")}</Badge> : null}
                          {current?.id === preset.id && now.model === model ? <CheckIcon className="size-3.5 text-primary" /> : null}
                        </MenuItem>
                      ))}
                    </MenuSubPopup>
                  </MenuSub>
                ) : (
                  <MenuItem key={preset.id} onClick={() => void pick(preset, preset.models[0] ?? null)}>
                    <ProviderLogo id={preset.id} label={preset.label} size={18} />
                    <span className="flex-1 truncate">{preset.label}</span>
                    {current?.id === preset.id ? <CheckIcon className="size-3.5 text-primary" /> : null}
                  </MenuItem>
                ),
              )}
            </MenuGroup>
          );
        })}
        <MenuSeparator />
        {current !== null && efforts.length > 0 ? (
          <MenuSub>
            <MenuSubTrigger>
              <GaugeIcon />
              <span className="flex-1">{t("Effort")}</span>
              <span className="text-xs text-muted-foreground">{t(EFFORTS[now.effort] ?? "Default")}</span>
            </MenuSubTrigger>
            <MenuSubPopup className="min-w-44">
              {["", ...efforts].map((effort) => (
                <MenuItem key={effort} onClick={() => void pick(current, now.model === "default" ? null : now.model, effort)}>
                  <span className="flex-1">{t(effort === "" ? "Default" : (EFFORTS[effort] ?? effort))}</span>
                  {now.effort === effort ? <CheckIcon className="size-3.5 text-primary" /> : null}
                </MenuItem>
              ))}
            </MenuSubPopup>
          </MenuSub>
        ) : null}
        <MenuItem onClick={onSetUp}>
          <Settings2Icon /> {t("Set up more providers…")}
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}
