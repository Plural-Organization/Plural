// A short choice among a few, all in sight: one press picks, and the picked one reads as raised.
import { cn } from "~/lib/utils";

export function Segmented<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string; title?: string }[]; onChange: (id: T) => void }) {
  return (
    <div role="radiogroup" aria-label={label} className="flex gap-0.5 rounded-lg bg-muted/60 p-0.5 ring-1 ring-foreground/6">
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
        </button>
      ))}
    </div>
  );
}
