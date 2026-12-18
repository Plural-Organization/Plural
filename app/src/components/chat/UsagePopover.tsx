// The context share in the composer footer, and behind it what the session spent: tokens by
// model and by sub-agent, a rough price where the model's is known, and an optional budget.
import { Popover } from "@base-ui/react/popover";
import { cacheHit, shortTokens, type Command, type ContextMeter, type SessionState, type UsageLine } from "@plural/client";
import { useState } from "react";
import { t } from "~/i18n";
import { costOf, dollars, writeBudget } from "~/lib/pricing";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

interface Total {
  key: string;
  label: string;
  detail: string;
  uses: number;
  input: number;
  output: number;
  cache: number;
  cost: number | null;
}

function add(into: Map<string, Total>, key: string, label: string, detail: string, line: UsageLine) {
  const found = into.get(key) ?? { key, label, detail, uses: 0, input: 0, output: 0, cache: 0, cost: 0 };
  const cost = costOf(line);
  found.uses += line.uses;
  found.input += line.usage.input_tokens + line.usage.cache_write_tokens;
  found.output += line.usage.output_tokens;
  found.cache += line.usage.cache_read_tokens;
  found.cost = found.cost === null || cost === null ? null : found.cost + cost;
  into.set(key, found);
}

export function spend(usage: UsageLine[]) {
  const models = new Map<string, Total>();
  const agents = new Map<string, Total>();
  let cost = 0;
  let priced = true;
  const sum = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 };
  for (const line of usage) {
    add(models, line.model, line.model, line.role, line);
    if (line.agent) add(agents, `${line.agent}·${line.model}`, line.agent, line.model, line);
    const price = costOf(line);
    if (price === null) priced = false;
    else cost += price;
    sum.input_tokens += line.usage.input_tokens;
    sum.output_tokens += line.usage.output_tokens;
    sum.cache_read_tokens += line.usage.cache_read_tokens;
    sum.cache_write_tokens += line.usage.cache_write_tokens;
  }
  return { models: [...models.values()], agents: [...agents.values()], cost, priced, anyPriced: usage.some((line) => costOf(line) !== null), sum };
}

interface UsagePopoverProps {
  state: SessionState;
  meter: ContextMeter | null;
  isHost: boolean;
  room: string;
  budget: number | null;
  onBudget: (value: number | null) => void;
  send: (command: Command) => void;
}

export function UsagePopover({ state, meter, isHost, room, budget, onBudget, send }: UsagePopoverProps) {
  const totals = spend(state.usage);
  // A subscription sign-in (Claude Code, Codex) is not billed per token; the price is what an API key would pay.
  const plan = /^(Claude Code|Codex CLI)(?: ·|$)/.test(state.agent);
  if (meter === null && state.usage.length === 0) return null;
  const over = budget !== null && totals.anyPriced && totals.cost >= budget;
  const tone = meter?.level === "danger" || over ? "text-destructive-foreground" : meter?.level === "warn" ? "text-warning-foreground" : "";
  return (
    <Popover.Root>
      <Popover.Trigger
        render={<Button size="xs" variant="ghost-muted" className={cn("ms-auto tabular-nums", tone)} />}
        title={meter ? t("{tokens} of {window} tokens in the context", { tokens: meter.tokens, window: meter.window }) : t("Usage")}
        aria-label={t("Usage and context")}
      >
        {meter ? <ContextRing share={meter.percent / 100} level={meter.level} /> : null}
        {meter ? (
          `${meter.percent}%`
        ) : totals.anyPriced && !plan ? (
          `~${dollars(totals.cost)}`
        ) : (
          <>
            <span className="hidden @lg/composer:inline">{t("{tokens} tokens", { tokens: shortTokens(totals.sum.input_tokens + totals.sum.output_tokens + totals.sum.cache_read_tokens + totals.sum.cache_write_tokens) })}</span>
            <span className="@lg/composer:hidden">{shortTokens(totals.sum.input_tokens + totals.sum.output_tokens + totals.sum.cache_read_tokens + totals.sum.cache_write_tokens)}</span>
          </>
        )}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={8} className="z-[130]">
          <Popover.Popup className="dropdown-glass w-[22rem] origin-(--transform-origin) rounded-xl p-1 text-xs shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)] outline-none transition-[opacity,scale] duration-150 data-[ending-style]:scale-95 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0">
            <Body plan={plan} state={state} meter={meter} isHost={isHost} room={room} budget={budget} onBudget={onBudget} send={send} totals={totals} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function ContextRing({ share, level }: { share: number; level: ContextMeter["level"] }) {
  const radius = 5;
  const length = 2 * Math.PI * radius;
  return (
    <svg viewBox="0 0 14 14" className="size-3.5 -rotate-90" aria-hidden>
      <circle cx="7" cy="7" r={radius} fill="none" strokeWidth="2" className="stroke-foreground/12" />
      <circle cx="7" cy="7" r={radius} fill="none" strokeWidth="2" strokeLinecap="round" strokeDasharray={`${Math.max(0.5, share * length)} ${length}`} className={level === "danger" ? "stroke-destructive" : level === "warn" ? "stroke-warning" : "stroke-foreground/55"} />
    </svg>
  );
}

function Section({ title, aside, children }: { title: string; aside?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="rounded-lg px-2.5 py-2">
      <div className="mb-1.5 flex items-baseline justify-between gap-2">
        <h3 className="font-medium text-foreground">{title}</h3>
        {aside ? <span className="text-muted-foreground">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

function Row({ label, detail, value, cost }: { label: string; detail?: string; value: string; cost?: string }) {
  return (
    <div className="flex items-baseline gap-2 py-0.5">
      <span className="min-w-0 flex-1 truncate">
        <span className="text-foreground/90">{label}</span>
        {detail ? <span className="ms-1.5 text-muted-foreground">{detail}</span> : null}
      </span>
      <span className="shrink-0 text-muted-foreground tabular-nums">{value}</span>
      {cost !== undefined ? <span className="w-14 shrink-0 text-end text-foreground/80 tabular-nums">{cost}</span> : null}
    </div>
  );
}

function Body({ plan, state, meter, isHost, room, budget, onBudget, send, totals }: Omit<UsagePopoverProps, "state"> & { plan: boolean; state: SessionState; totals: ReturnType<typeof spend> }) {
  const [draft, setDraft] = useState(budget === null ? "" : String(budget));
  const context = state.context;
  const hit = cacheHit(totals.sum);
  const save = () => {
    const value = Number(draft.replace(/[$,\s]/g, ""));
    const next = draft.trim() === "" || !Number.isFinite(value) || value <= 0 ? null : Math.round(value * 100) / 100;
    writeBudget(room, next);
    onBudget(next);
    setDraft(next === null ? "" : String(next));
  };
  const share = budget !== null && totals.anyPriced ? Math.min(1, totals.cost / budget) : 0;
  return (
    <div className="flex flex-col divide-y divide-foreground/6">
      {meter !== null && context !== null ? (
        <Section title={t("Context")} aside={`${meter.tokens} / ${meter.window}`}>
          <div className="h-1.5 overflow-hidden rounded-full bg-foreground/8">
            <div className={cn("h-full rounded-full transition-[width] duration-500", meter.level === "danger" ? "bg-destructive" : meter.level === "warn" ? "bg-warning" : "bg-foreground/50")} style={{ width: `${meter.percent}%` }} />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2 text-muted-foreground">
            <span>{t("The agent compacts on its own at {tokens}; the model holds {window}", { tokens: meter.window, window: shortTokens(context.window) })}</span>
            {isHost ? (
              <Button size="xs" variant="outline" onClick={() => send({ type: "context.compact" })}>
                {t("Compact now")}
              </Button>
            ) : null}
          </div>
        </Section>
      ) : null}
      <Section title={t("Spent in this session")} aside={totals.anyPriced ? (plan ? t("about {cost} at API prices", { cost: dollars(totals.cost) }) : t("about {cost}, an estimate", { cost: dollars(totals.cost) })) : undefined}>
        {state.usage.length === 0 ? (
          <p className="text-muted-foreground">{t("Nothing spent yet.")}</p>
        ) : (
          <>
            <Row label={t("Tokens in")} value={shortTokens(totals.sum.input_tokens + totals.sum.cache_write_tokens)} />
            <Row label={t("Tokens out")} value={shortTokens(totals.sum.output_tokens)} />
            <Row label={t("Read from cache")} detail={hit === null ? undefined : t("{share}% of the prompt", { share: Math.round(hit * 100) })} value={shortTokens(totals.sum.cache_read_tokens)} />
            {plan ? <p className="pt-1 text-muted-foreground">{t("Your subscription covers this session, so the price is only a guide.")}</p> : null}
            {!totals.priced && totals.anyPriced ? <p className="pt-1 text-muted-foreground">{t("Some models have no known price, so the estimate leaves them out.")}</p> : null}
          </>
        )}
      </Section>
      {totals.models.length > 0 ? (
        <Section title={t("By model")}>
          {totals.models.map((total) => (
            <Row key={total.key} label={total.label} detail={`${total.uses}×`} value={`${shortTokens(total.input)} / ${shortTokens(total.output)}`} cost={total.cost === null ? "–" : dollars(total.cost)} />
          ))}
        </Section>
      ) : null}
      {totals.agents.length > 0 ? (
        <Section title={t("By sub-agent")}>
          {totals.agents.map((total) => (
            <Row key={total.key} label={total.label} detail={total.detail} value={`${shortTokens(total.input)} / ${shortTokens(total.output)}`} cost={total.cost === null ? "–" : dollars(total.cost)} />
          ))}
        </Section>
      ) : null}
      <Section title={t("Budget")} aside={budget !== null ? t("{spent} of {budget}", { spent: dollars(totals.cost), budget: dollars(budget) }) : undefined}>
        {budget !== null ? (
          <div className="mb-2 h-1 overflow-hidden rounded-full bg-foreground/8">
            <div className={cn("h-full rounded-full", share >= 1 ? "bg-destructive" : share >= 0.8 ? "bg-warning" : "bg-foreground/50")} style={{ width: `${share * 100}%` }} />
          </div>
        ) : null}
        <form
          className="flex items-center gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            save();
          }}
        >
          <label className="flex h-7 min-w-0 flex-1 items-center gap-1 rounded-md bg-foreground/[0.05] px-2 ring-1 ring-inset ring-foreground/8 focus-within:ring-foreground/20">
            <span className="text-muted-foreground">$</span>
            <input value={draft} onChange={(event) => setDraft(event.target.value)} inputMode="decimal" placeholder={t("No limit")} aria-label={t("Budget for this session in dollars")} className="min-w-0 flex-1 bg-transparent text-foreground tabular-nums outline-none placeholder:text-placeholder" />
          </label>
          <Button size="xs" variant="outline" type="submit">
            {t("Save")}
          </Button>
        </form>
        <p className="mt-1.5 text-muted-foreground">{t("Plural warns you here when the estimate passes it. Kept on this computer.")}</p>
      </Section>
    </div>
  );
}
