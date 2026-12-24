// Work in this channel that a colleague hands to whoever takes it first (ADR 0063), above the chat until it is taken.
import type { TeamTask } from "@plural/client";
import { ForwardIcon } from "lucide-react";
import { t } from "~/i18n";
import { Button } from "../../ui/button";
import type { ChatPeople } from "../ChannelChat";
import { personName, Words } from "./parts";

/** More than these are found in the list of tasks. */
const SHOWN = 2;

export function FreeWork({ tasks, people, onOpen }: { tasks: readonly TeamTask[]; people: ChatPeople; onOpen: (id: string) => void }) {
  return (
    <ul aria-label={t("Work to go on with")} className="shrink-0 divide-y border-b bg-warning-surface">
      {tasks.slice(0, SHOWN).map((task) => (
        <li key={task.id} className="flex items-center gap-2.5 px-4 py-2 text-xs">
          <ForwardIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1">
            <span className="block truncate font-medium"><Words text={task.title} /></span>
            <span className="block truncate text-muted-foreground">{t("{name} hands it to whoever takes it first", { name: personName(people, task.handoff?.by ?? "") })}</span>
          </span>
          <Button size="xs" variant="outline" onClick={() => onOpen(task.id)}>{t("Look and take")}</Button>
        </li>
      ))}
    </ul>
  );
}
