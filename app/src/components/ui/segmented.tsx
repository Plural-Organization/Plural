// A short choice among a few, all in sight: one press picks, and the picked one reads as raised.
import type { KeyboardEvent } from "react";
import { cn } from "~/lib/utils";

/** Which of `count` choices an arrow key goes to from `at`, around the ends; null for any other key. */
export function arrowTo(key: string, at: number, count: number): number | null {
  const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : key === "ArrowLeft" || key === "ArrowUp" ? -1 : 0;
  return step === 0 || at === -1 ? null : (at + step + count) % count;
}

/** On a group of radios or tabs that are buttons: the arrow keys go to the next one and pick it. */
export function pickWithArrows(event: KeyboardEvent<HTMLElement>): void {
  const choices = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="radio"], [role="tab"]')].filter((choice) => !choice.disabled);
  const next = arrowTo(event.key, choices.findIndex((choice) => choice === event.target), choices.length);
  if (next === null) return;
  event.preventDefault();
  choices[next]!.focus();
  choices[next]!.click();
}

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string; title?: string; count?: { value: number; title: string } }[]; onChange: (id: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} onKeyDown={pickWithArrows} className="flex gap-0.5 rounded-lg bg-muted/60 p-0.5 ring-1 ring-foreground/6">
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          role="radio"
          aria-checked={value === option.id}
          title={option.title ?? option.label}
          onClick={() => value !== option.id && onChange(option.id)}
          className={cn(
            "min-w-0 flex-1 truncate rounded-md px-2 py-1 text-xs outline-none transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring phone:py-2 phone:text-sm",
            value === option.id ? "bg-background font-medium text-foreground shadow-sm ring-1 ring-foreground/8" : "text-muted-foreground hover:text-foreground",
          )}
        >
          {option.label}
          {option.count !== undefined && option.count.value > 0 ? (
            <span className="ms-1.5 rounded-full bg-attention px-1.5 text-[0.65rem] font-semibold text-attention-contrast tabular-nums" title={option.count.title}>
              {option.count.value}
            </span>
          ) : null}
        </button>
      ))}
    </div>
  );
}
