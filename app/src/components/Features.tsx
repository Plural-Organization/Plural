// What Plural does, in six tiles, on the first screen of setup.
import { ArrowLeftRightIcon, BookOpenIcon, BotIcon, CableIcon, MessagesSquareIcon, ShieldCheckIcon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";

export const FEATURES = [
  { icon: MessagesSquareIcon, title: "Live sessions", body: "Everyone in the session sees each reply, command and diff as it happens." },
  { icon: ShieldCheckIcon, title: "You approve", body: "Edits and commands wait for the host's yes. Trust a teammate to skip it." },
  { icon: ArrowLeftRightIcon, title: "Task handoff", body: "Give a task to a teammate's agent. It runs on their computer and reports back." },
  { icon: BookOpenIcon, title: "Shared context", body: "Pages for the organization and each channel, which every agent reads." },
  { icon: CableIcon, title: "Connectors", body: "MCP servers reached through the hub, so no key lands on a session's computer." },
  { icon: BotIcon, title: "Any agent", body: "Claude Code, Codex, an API key or a model on this computer." },
] as const;

export function FeatureGrid({ className }: { className?: string }) {
  return (
    <ul className={cn("grid grid-cols-2 gap-2 sm:grid-cols-3", className)}>
      {FEATURES.map((feature, index) => (
        <li key={feature.title} className="feature-tile flex flex-col gap-1.5 rounded-xl border bg-card/60 p-3 text-left backdrop-blur-sm" style={{ animationDelay: `${150 + index * 60}ms` }}>
          <span className="flex size-7 items-center justify-center rounded-lg bg-primary/12 text-primary">
            <feature.icon className="size-4" />
          </span>
          <span className="text-sm font-medium">{t(feature.title)}</span>
          <span className="text-xs leading-snug text-pretty text-muted-foreground">{t(feature.body)}</span>
        </li>
      ))}
    </ul>
  );
}
