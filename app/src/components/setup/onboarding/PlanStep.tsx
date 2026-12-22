// The chapter about the price, and the calculator it shares with Settings.
import type { BillingInterval } from "@plural/client";
import { CheckIcon, MinusIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { money } from "~/lib/money";
import { FREE, PRICE, teamPrice } from "~/lib/price";
import { cn } from "~/lib/utils";
import { IntervalPick } from "../PlanCard";
import { CREW, Glass, Split } from "./parts";

const SEATS = CREW.length;

/** Add and remove members and see the price; the same numbers the payment page charges. */
export function PlanCalculator({ start = 5 }: { start?: number }) {
  const [members, setMembers] = useState(Math.min(SEATS, Math.max(1, start)));
  const [interval, setInterval] = useState<BillingInterval>("year");
  const paid = members > FREE.members;
  const { month, charge } = teamPrice(members, interval);
  const rows: [string, string, string][] = [
    [t("Members"), t("up to {count}", { count: FREE.members }), t("no limit")],
    [t("Guests"), t("free"), t("free")],
    [t("Channels"), String(FREE.channels), t("no limit")],
    [t("Shared sessions"), String(FREE.rooms), t("no limit")],
  ];
  const step = "flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full border-[1.5px] border-foreground/40 transition-colors outline-none hover:bg-foreground/10 focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default disabled:opacity-40";
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-base font-semibold">{t("Work it out for your team")}</p>
        <IntervalPick interval={interval} onInterval={setInterval} />
      </div>
      <div className="flex items-center gap-4">
        <button type="button" aria-label={t("One member less")} disabled={members === 1} onClick={() => setMembers(members - 1)} className={step}><MinusIcon className="size-5" /></button>
        <div aria-hidden className="@container min-w-0 flex-1">
          <div className="mx-auto grid max-w-56 grid-cols-5 gap-1.5 @xs:max-w-none @xs:grid-cols-10">
            {CREW.map((letter, index) => (
              <span key={letter} className={cn("flex aspect-square items-center justify-center rounded-full text-[15px] font-bold transition-colors duration-200", index >= members ? "border-[1.5px] border-dashed border-foreground/35" : paid ? "bg-foreground text-background" : "bg-[#7ff0b2] text-[#06301b]")}>
                {index < members ? letter : null}
              </span>
            ))}
          </div>
        </div>
        <button type="button" aria-label={t("One member more")} disabled={members === SEATS} onClick={() => setMembers(members + 1)} className={step}><PlusIcon className="size-5" /></button>
      </div>
      <div role="status" className="flex flex-wrap items-end gap-x-5 gap-y-3 rounded-[1.375rem] bg-foreground/[0.07] px-5 py-4.5">
        <div className="flex min-w-0 flex-1 basis-52 flex-col gap-1.5">
          <p className="text-base font-semibold">{t("{count} {count:member|members}", { count: members })} · {paid ? "Team" : t("Free")}</p>
          <p className="text-sm leading-relaxed text-foreground/80">
            {!paid
              ? t("Up to {count} members there is nothing to pay.", { count: FREE.members })
              : interval === "year"
                ? t("{count} × ${price}. Charged once a year: ${total} plus tax.", { count: members, price: PRICE.year, total: money(charge) })
                : t("{count} × ${price}. Charged every month, plus tax.", { count: members, price: PRICE.month })}
          </p>
        </div>
        <p className="flex items-baseline gap-2">
          <span className="font-(family-name:--font-display) text-5xl leading-none font-bold tracking-tight">${paid ? money(month) : 0}</span>
          <span className="text-[13px] text-foreground/80">{t("a month")}</span>
        </p>
      </div>
      <table className="w-full text-sm">
        <thead>
          <tr>
            <td />
            <th scope="col" className="w-[28%] pb-2 text-center font-semibold">{t("Free")}</th>
            <th scope="col" className="w-[28%] pb-2 text-center font-semibold">Team</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, free, team]) => (
            <tr key={name} className="border-t border-foreground/10">
              <th scope="row" className="py-2.5 text-start font-normal text-foreground/85">{name}</th>
              <td className="text-center">{free}</td>
              <td className="text-center font-semibold">{team}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function PlanStep({ actions }: { actions: React.ReactNode }) {
  const facts = [
    [t("Up to {count} members"), t("free, for as long as you like.")],
    [t("14 days of Team"), t("start by themselves in your first organization. No card, nothing is charged after.")],
    [t("To add a fourth"), t("you need Team. Then every member is paid for, not only the fourth.")],
  ] as const;
  return (
    <Split
      title={t("What it costs")}
      text={t("One person pays for the whole organization: its owner. Only members are paid for, guests are free.")}
      actions={actions}
      note={t("Later all your plans are in Settings, under Plans.")}
      aside={<Glass className="p-6"><PlanCalculator /></Glass>}
    >
      <ul className="flex flex-col gap-3.5 text-[15px] leading-relaxed text-white/88">
        {facts.map(([lead, rest]) => (
          <li key={lead} className="flex gap-3"><CheckIcon className="mt-0.5 size-5 shrink-0 text-[#7ff0b2]" /> <span><b className="text-white">{lead.replace("{count}", String(FREE.members))}</b> {rest}</span></li>
        ))}
      </ul>
    </Split>
  );
}
