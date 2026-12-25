// What an agent is about to do in the person's name in a channel or their inbox (ADR 0064): every word that goes
// out, and whom it goes to.
import type { FeedItem } from "@plural/client";
import { InboxIcon, ListTodoIcon, MessageSquareIcon, MessageSquareQuoteIcon } from "lucide-react";
import type { ReactNode } from "react";
import { t, tx } from "~/i18n";
import { fileName, inboxLine, taskTitle, type AskedAct, type TaskAct } from "~/lib/teamActs";
import { Words } from "../hub/tasks/parts";

const ACTS: Record<TaskAct, [asked: string, go: string]> = {
  now: ["Move {task} to “Up next”?", "Move"],
  later: ["Put {task} by for later?", "Move"],
  accept: ["Accept {task} as a task for the team?", "Accept"],
  done: ["Mark {task} as done?", "Mark as done"],
  drop: ["Close {task} as not needed?", "Close it"],
  reopen: ["Reopen {task}?", "Reopen"],
  give_back: ["Give {task} back for others to take?", "Give back"],
  resume: ["Take {task} back from review to work on it?", "Back to work"],
  ask_review: ["Ask {person} to look at {task}?", "Ask to look"],
  reviewed: ["Say that you looked at {task}?", "I looked at it"],
  archive: ["Put {task} in the archive?", "Archive"],
  restore: ["Bring {task} back from the archive?", "Bring back"],
};
const ANSWERS: Record<"answer" | "decline" | "done", [asked: string, go: string]> = {
  answer: ["Send this answer to {person}?", "Send"],
  decline: ["Refuse what {person} asks, with these words?", "Refuse"],
  done: ["Tell {person} that it is done?", "Send"],
};

export interface ActCard {
  icon: ReactNode;
  title: ReactNode;
  /** Who will see it. */
  seen: string;
  go: string;
  body: ReactNode;
}

const Whole = ({ text }: { text: string }) => (
  <p tabIndex={0} aria-label={t("The whole text")} className="max-h-72 overflow-y-auto rounded-lg border border-foreground/[0.08] bg-background/60 px-3 py-2.5 text-xs leading-relaxed wrap-anywhere whitespace-pre-wrap outline-none focus-visible:ring-2 focus-visible:ring-ring">
    <Words text={text} />
  </p>
);
const Quoted = ({ text }: { text: string }) => (
  <p className="max-h-24 overflow-y-auto border-s-2 border-foreground/15 ps-2.5 text-xs wrap-anywhere whitespace-pre-wrap text-muted-foreground">
    <Words text={text} />
  </p>
);

/** `items` is the session so far: what a number or an id stands for was shown there. */
export function actCard(asked: AskedAct, items: readonly FeedItem[]): ActCard {
  const team = t("The whole organization will see it as yours");
  if (asked.kind === "task" || asked.kind === "rewrite") {
    const name = asked.task ?? t("this session's task");
    const task = <b className="wrap-anywhere"><Words text={asked.channel === null ? name : `${name} #${asked.channel}`} /></b>;
    const title = asked.task === null ? null : taskTitle(items, asked.task, asked.channel);
    const named = title === null ? null : <p className="text-sm wrap-anywhere"><Words text={title} /></p>;
    if (asked.kind === "task") {
      const [text, go] = ACTS[asked.act];
      return { icon: <ListTodoIcon />, title: tx(text, { task, person: <b className="wrap-anywhere"><Words text={asked.person ?? ""} /></b> }), seen: team, go: t(go), body: named };
    }
    return {
      icon: <ListTodoIcon />,
      title: tx("Rewrite {task}?", { task }),
      seen: team,
      go: t("Rewrite"),
      body: (
        <>
          {named}
          {asked.title !== null ? <p className="text-sm font-medium wrap-anywhere"><Words text={asked.title} /></p> : null}
          {asked.text !== null ? <Whole text={asked.text} /> : null}
        </>
      ),
    };
  }
  if (asked.kind === "note") {
    const file = <b className="wrap-anywhere"><Words text={fileName(items, asked.file) ?? asked.file} /></b>;
    const closing = asked.closes > 0 ? t("Closes {count} {count:note|notes}", { count: asked.closes }) : null;
    return {
      icon: <MessageSquareQuoteIcon />,
      title: asked.text === null ? tx("Close notes on {file}?", { file }) : tx("Leave this note on {file}?", { file }),
      seen: team,
      go: asked.text === null ? t("Close them") : t("Leave the note"),
      body: (
        <>
          {asked.quote !== null ? <Quoted text={asked.quote} /> : null}
          {asked.text !== null ? <Whole text={asked.text} /> : null}
          {closing !== null ? <p className="text-xs text-muted-foreground">{closing}</p> : null}
        </>
      ),
    };
  }
  if (asked.kind === "message")
    return {
      icon: <MessageSquareIcon />,
      title: asked.channel === null ? t("Send this message to this session's channel?") : tx("Send this message to {channel}?", { channel: <b className="wrap-anywhere">#<Words text={asked.channel} /></b> }),
      seen: team,
      go: t("Send"),
      body: <Whole text={asked.text} />,
    };
  const line = inboxLine(items, asked.item);
  const [text, go] = ANSWERS[asked.verb];
  return {
    icon: <InboxIcon />,
    title: tx(text, { person: <b className="wrap-anywhere"><Words text={line?.from ?? asked.item} /></b> }),
    seen: t("It is sent as yours"),
    go: t(go),
    body: (
      <>
        {line !== null ? <Quoted text={line.text} /> : null}
        <Whole text={asked.text} />
      </>
    ),
  };
}
