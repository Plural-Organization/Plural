// The parts every settings page is built from, so each page reads the same way: a page heading
// with one sentence on what it is for, sections with a quiet label, a card of rows, and in each
// row a title, a sentence, and its control. Controls are HeroUI's, so only the control slot sits
// inside `.hero`: the rest of a row keeps the app's own tokens (a T3 Badge reads them).
import { Description, ListBox, Radio, RadioGroup, Select, Switch, type Key } from "@heroui/react";
import { CheckIcon, RotateCcwIcon } from "lucide-react";
import { useEffect, useId, useState, type ReactNode } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { Button } from "../ui/button";

/** The top of a settings page: its name, a sentence on what it is for, and an optional action. */
export function Page({ title, note, action, children }: { title: string; note?: ReactNode; action?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-7">
      <header className="flex flex-col gap-1 pe-10">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          <h1 className="min-w-0 flex-1 text-lg font-semibold tracking-tight text-balance">{t(title)}</h1>
          {action ? <div className="-me-2 flex shrink-0 items-center gap-2">{action}</div> : null}
        </div>
        {note ? <p className="max-w-[40rem] text-sm leading-relaxed text-pretty text-muted-foreground">{typeof note === "string" ? t(note) : note}</p> : null}
      </header>
      {children}
    </div>
  );
}

/** A labelled group of rows. The label is quiet so the rows carry the page. */
export function Section({ title, note, aside, children, bare = false }: { title?: string; note?: ReactNode; aside?: ReactNode; children: ReactNode; bare?: boolean }) {
  const id = useId();
  return (
    <section aria-labelledby={title ? id : undefined} className="flex min-w-0 flex-col gap-2">
      {title || aside ? (
        <div className="flex flex-wrap items-end gap-x-3 gap-y-1 px-1">
          <div className="min-w-0 flex-1 basis-56">
            {title ? (
              <h2 id={id} className="text-xs font-medium text-muted-foreground">
                {t(title)}
              </h2>
            ) : null}
            {note ? <p className="mt-0.5 text-xs leading-relaxed text-pretty text-muted-foreground/80">{typeof note === "string" ? t(note) : note}</p> : null}
          </div>
          {aside}
        </div>
      ) : null}
      {bare ? children : <Card>{children}</Card>}
    </section>
  );
}

/** The card a section's rows sit in. */
export function Card({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("flex min-w-0 flex-col divide-y divide-border overflow-hidden rounded-xl border bg-card", className)}>{children}</div>;
}

/**
 * One setting: a title and a sentence on the left, its control on the right. When the two do not
 * fit side by side (a long translation, a narrow window) the control drops under the text.
 */
export function Row({
  title,
  note,
  media,
  badge,
  children,
  footer,
  className,
  dim = false,
}: {
  title: ReactNode;
  note?: ReactNode;
  media?: ReactNode;
  badge?: ReactNode;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  dim?: boolean;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-3 px-4 py-3.5", className)}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-3">
        <div className={cn("flex min-w-0 flex-1 basis-64 items-center gap-3", dim && "opacity-60")}>
          {media}
          <div className="min-w-0 flex-1">
            <p className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-sm font-medium">
              <span className="min-w-0 break-words">{typeof title === "string" ? t(title) : title}</span>
              {badge}
            </p>
            {note ? <div className="mt-0.5 max-w-[38rem] text-xs leading-relaxed text-pretty text-muted-foreground">{typeof note === "string" ? t(note) : note}</div> : null}
          </div>
        </div>
        {children ? <div className="hero flex shrink-0 flex-wrap items-center gap-2">{children}</div> : null}
      </div>
      {footer}
    </div>
  );
}

/** A line under a row that says how its last action went: busy, done, or what went wrong. */
export function Outcome({ tone, children }: { tone: "muted" | "success" | "danger"; children: ReactNode }) {
  return (
    <p
      role={tone === "danger" ? "alert" : "status"}
      className={cn(
        "rounded-lg px-3 py-2 text-xs leading-relaxed text-pretty break-words",
        tone === "danger" ? "bg-destructive/8 text-destructive-foreground" : tone === "success" ? "bg-success/8 text-success-foreground" : "bg-foreground/[0.04] text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}

/** On or off, named for screen readers by the row it sits in. */
export function Toggle({ on, onChange, label }: { on: boolean; onChange: (on: boolean) => void; label: string }) {
  return (
    <Switch isSelected={on} onChange={onChange} aria-label={t(label)}>
      <Switch.Content>
        <Switch.Control>
          <Switch.Thumb />
        </Switch.Control>
      </Switch.Content>
    </Switch>
  );
}

/** One value from a short list. */
export function Pick<T extends string | number>({ value, options, onChange, label, className }: { value: T; options: { value: T; label: string }[]; onChange: (value: T) => void; label: string; className?: string }) {
  return (
    <Select aria-label={t(label)} className={cn("w-44", className)} value={String(value)} onChange={(key) => onChange(options.find((option) => String(option.value) === String(key as Key))!.value)}>
      <Select.Trigger>
        <Select.Value />
        <Select.Indicator />
      </Select.Trigger>
      <Select.Popover>
        <ListBox>
          {options.map((option) => (
            <ListBox.Item key={String(option.value)} id={String(option.value)} textValue={t(option.label)}>
              {t(option.label)}
              <ListBox.ItemIndicator />
            </ListBox.Item>
          ))}
        </ListBox>
      </Select.Popover>
    </Select>
  );
}

/** One of a few answers to a question, each with its own sentence: HeroUI radios as card rows. */
export function Choice<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { value: T; label: string; note: string }[]; onChange: (value: T) => void }) {
  return (
    <RadioGroup aria-label={t(label)} value={value} onChange={(next) => onChange(next as T)} className="hero gap-0 divide-y divide-border">
      {options.map((option) => (
        <Radio
          key={option.value}
          value={option.value}
          className="group/choice !mt-0 flex cursor-pointer flex-col gap-0.5 px-4 py-3.5 transition-colors duration-150 hover:bg-foreground/[0.025] data-[selected=true]:bg-primary/[0.05]"
        >
          <Radio.Content className="flex w-full items-center gap-3 text-sm font-medium">
            <Radio.Control>
              <Radio.Indicator />
            </Radio.Control>
            <span className="min-w-0 flex-1 break-words">{t(option.label)}</span>
          </Radio.Content>
          <Description className="ps-7 text-xs leading-relaxed text-pretty text-muted-foreground">{t(option.note)}</Description>
        </Radio>
      ))}
    </RadioGroup>
  );
}

/** Puts this page's settings back as they came. Cheap to redo, so it asks nothing. */
export function ResetButton({ onReset }: { onReset: () => void }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <Button
      size="sm"
      variant="ghost-muted"
      onClick={() => {
        onReset();
        setDone(true);
      }}
    >
      {done ? <CheckIcon className="text-success" /> : <RotateCcwIcon />}
      {t("Reset this page")}
    </Button>
  );
}
