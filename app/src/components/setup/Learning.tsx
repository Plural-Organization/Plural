// Settings → Learning: short lessons shown on the app itself, in two parts, for working alone and with a team. They
// stay here after the first run, with what is done ticked, so the next step can always be found.
import type { OrganizationView } from "@plural/client";
import { ArrowRightIcon, CheckIcon, CreditCardIcon, RotateCcwIcon, UserIcon, UsersIcon } from "lucide-react";
import { useState, type CSSProperties } from "react";
import { t } from "~/i18n";
import { lessonsDone, lessonsFor, type Lesson, type Part } from "~/lib/lessons";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import type { HubAsk } from "../HubDialogs";
import { LogoMark } from "../LogoMark";
import { Button } from "../ui/button";
import { PlanCalculator } from "./PlanCalculator";
import { Page } from "./SettingsKit";
import { TeamSteps } from "./TeamSteps";

/** What the page is given from outside Settings. */
export interface LearningOf {
  organizations: readonly OrganizationView[];
  /** The organization on screen, whose first steps are shown when this person runs it. */
  current: string | null;
  onStart: (lesson: Lesson) => void;
  /** Something of an organization's first steps, done in the organization itself. */
  onAsk: (organization: string, ask: HubAsk) => void;
  onContext: (organization: string) => void;
}

const PARTS: { id: Part; title: string; note: string; icon: typeof UserIcon }[] = [
  { id: "solo", title: "For yourself", note: "You and your agent. Free.", icon: UserIcon },
  { id: "team", title: "With a team", note: "Shared channels, sessions and a plan.", icon: UsersIcon },
];

export function Learning({ organizations, current, signedIn, onStart, onAsk, onContext, onPlans, onSignIn }: LearningOf & { signedIn: boolean; onPlans: () => void; onSignIn: () => void }) {
  const [done] = useState(lessonsDone);
  const runs = organizations.filter((view) => view.me.role !== "member");
  const lessons = lessonsFor({ hosts: shell().can.host, desktop: shell().can.terminal, organizations: organizations.length, manages: runs.length > 0 });
  const shown = runs.find((view) => view.organization.id === current) ?? runs[0];
  const parts = PARTS.map((part) => ({ ...part, lessons: lessons.filter((lesson) => lesson.part === part.id) })).filter((part) => part.id === "solo" || shell().can.hub);
  const passed = lessons.filter((lesson) => done.includes(lesson.id)).length;
  // The picture, the heading and each lesson are rows both cards share, so they are of one size, line for line.
  const rows = 2 + Math.max(...parts.map((part) => part.lessons.length));
  return (
    <Page title="Get at home in Plural" note="Short lessons right on the buttons you will use. Nothing is locked: do it along with them or only look.">
      <div className="grid gap-5 @4xl:grid-cols-2">
        {parts.map((part) => (
          <PartCard key={part.id} {...part} rows={rows} done={done} next={lessons.find((lesson) => !done.includes(lesson.id))?.id ?? null} onStart={onStart} />
        ))}
      </div>
      <p role="status" className="-mt-3 text-center text-xs text-muted-foreground">{passed === lessons.length ? t("All lessons are done. Repeat any of them whenever you like.") : t("Lessons done: {done} of {all}", { done: passed, all: lessons.length })}</p>
      {!shell().can.hub ? null : !signedIn ? (
        <div className="flex flex-wrap items-center gap-4 rounded-2xl border bg-card p-5">
          <p className="min-w-0 flex-1 basis-64 text-sm text-pretty">{t("An organization belongs to an account. Sign in, and here will be the first steps of your team.")}</p>
          <Button onClick={onSignIn}>{t("Sign in")}</Button>
        </div>
      ) : shown !== undefined ? (
        <TeamSteps key={shown.organization.id} view={shown} onAsk={(ask) => onAsk(shown.organization.id, ask)} onContext={() => onContext(shown.organization.id)} />
      ) : null}
      {shell().can.hub ? <PlansCard onPlans={onPlans} /> : null}
    </Page>
  );
}

export function Progress({ done, all, className }: { done: number; all: number; className?: string }) {
  return (
    <div role="progressbar" aria-label={t("{done} of {all}", { done, all })} aria-valuemin={0} aria-valuemax={all} aria-valuenow={done} className={cn("h-1.5 overflow-hidden rounded-full bg-foreground/10", className)}>
      <div className="h-full rounded-full bg-foreground transition-[width] duration-500" style={{ width: `${all === 0 ? 0 : (done / all) * 100}%` }} />
    </div>
  );
}

function PartCard({ id, title, note, icon: Icon, lessons, rows, done, next, onStart }: { id: Part; title: string; note: string; icon: typeof UserIcon; lessons: Lesson[]; rows: number; done: readonly string[]; next: string | null; onStart: (lesson: Lesson) => void }) {
  const passed = lessons.filter((lesson) => done.includes(lesson.id)).length;
  return (
    <section aria-label={t(title)} style={{ "--rows": `span ${rows}` } as CSSProperties} className="flex min-w-0 flex-col overflow-hidden rounded-2xl border bg-card @4xl:grid @4xl:[grid-row:var(--rows)] @4xl:grid-rows-subgrid @4xl:gap-0">
      <Picture part={id} />
      <div className="flex flex-col gap-3 p-4 pb-3">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight"><Icon className="size-4.5 shrink-0" strokeWidth={2} /> {t(title)}</h2>
            <p className="mt-0.5 text-sm text-pretty text-muted-foreground">{t(note)}</p>
          </div>
          <span className="shrink-0 pt-1 text-sm font-medium tabular-nums">{t("{done} of {all}", { done: passed, all: lessons.length })}</span>
        </div>
        <Progress done={passed} all={lessons.length} />
      </div>
      <ol className="flex flex-col pb-1 @4xl:contents">
        {lessons.map((lesson, index) => {
          const ticked = done.includes(lesson.id);
          return (
            <li key={lesson.id} className="mx-4 flex min-h-16 min-w-0 items-center gap-3 border-border py-2.5 not-first:border-t">
              <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold tabular-nums", ticked ? "bg-success/15 text-success-foreground" : "bg-foreground/[0.07]")}>
                {ticked ? <CheckIcon className="size-3.5" aria-label={t("Done")} /> : index + 1}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm leading-snug font-medium text-pretty">{t(lesson.title)}</span>
                <span className="block text-xs text-pretty text-muted-foreground">{t(lesson.note)}</span>
              </span>
              <Button size="sm" variant={ticked ? "ghost" : lesson.id === next ? "default" : "outline"} className="shrink-0 phone:h-10" aria-label={`${ticked ? t("Repeat") : t("Start")}: ${t(lesson.title)}`} onClick={() => onStart(lesson)}>
                {ticked ? <RotateCcwIcon /> : null}
                {ticked ? t("Repeat") : t("Start")}
              </Button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

const FACE = "flex shrink-0 items-center justify-center rounded-full bg-popover text-sm font-semibold shadow-sm ring-1 ring-foreground/12";
const Agent = ({ className }: { className?: string }) => <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-xl bg-foreground text-background shadow-sm", className)}><LogoMark className="size-5" /></span>;

/** One person with an agent, or people with theirs around one channel. */
function Picture({ part }: { part: Part }) {
  return (
    <div aria-hidden className="relative flex h-32 items-center justify-center overflow-hidden border-b bg-foreground/[0.03]">
      <div className="pixel-grid" />
      {part === "solo" ? (
        <div className="relative flex items-center gap-3">
          <span className={cn(FACE, "size-12")}><UserIcon className="size-5" /></span>
          <span className="w-10 border-t-2 border-dashed border-foreground/30" />
          <Agent className="size-12 rounded-2xl" />
        </div>
      ) : (
        <div className="relative flex items-center gap-3">
          {["A", "L"].map((letter) => (
            <span key={letter} className="flex flex-col items-center gap-1.5"><span className={cn(FACE, "size-9")}>{letter}</span><Agent className="size-7 rounded-lg" /></span>
          ))}
          <span className="rounded-xl border bg-popover px-3.5 py-2.5 text-sm font-semibold shadow-sm"><span className="text-muted-foreground"># </span>backend</span>
          {["M", "T"].map((letter) => (
            <span key={letter} className="flex flex-col items-center gap-1.5"><span className={cn(FACE, "size-9")}>{letter}</span><Agent className="size-7 rounded-lg" /></span>
          ))}
        </div>
      )}
    </div>
  );
}

/** Where the plans of organizations are, and what a team would cost. */
function PlansCard({ onPlans }: { onPlans: () => void }) {
  const facts = [t("Working alone costs nothing."), t("Each organization has a plan of its own, and its owner pays for it."), t("Members are paid for, guests are always free.")];
  return (
    <section aria-label={t("How plans work")} className="grid min-w-0 gap-6 rounded-2xl border bg-card p-5 @4xl:grid-cols-[minmax(0,0.8fr)_minmax(0,1fr)]">
      <div className="flex min-w-0 flex-col items-start gap-4">
        <span className="flex size-11 items-center justify-center rounded-xl bg-foreground/[0.07]"><CreditCardIcon className="size-5" /></span>
        <h2 className="text-lg font-bold tracking-tight">{t("How plans work")}</h2>
        <ul className="flex flex-col gap-2.5 text-sm leading-relaxed">
          {facts.map((fact) => <li key={fact} className="flex gap-2.5"><CheckIcon className="mt-1 size-3.5 shrink-0 text-success-foreground" /> <span className="text-pretty">{fact}</span></li>)}
        </ul>
        <Button variant="outline" onClick={onPlans}>{t("Plans of your organizations")} <ArrowRightIcon /></Button>
      </div>
      <PlanCalculator />
    </section>
  );
}
