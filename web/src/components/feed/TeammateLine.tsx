import type { FeedItem } from "@plural/client";
import { PersonAvatar } from "../PersonAvatar";
import { Markdown } from "./Markdown";
import styles from "./Feed.module.css";

type Tool = Extract<FeedItem, { kind: "tool" }>;

/** A task the agent handed to a teammate's agent, shown as that agent answering: who, what it was
 * asked, its live steps while it works on their computer, and its report as a message. */
export function TeammateLine({ item }: { item: Tool }) {
  const person = String(item.call.args["person"] ?? "A teammate");
  const task = String(item.call.args["task"] ?? "");
  const footer = item.output.match(/\n\n\[(.+?) · (.+?)\]\s*$/);
  const first = item.live.split("\n")[0] ?? "";
  const agent = footer?.[2] ?? (first.startsWith(`${person}'s `) ? first.slice(person.length + 3) : "agent");
  const steps = item.live.split("\n").filter((line) => line.startsWith("· ")).map((line) => line.slice(2));
  const took = item.live.includes(" took it");
  const report = footer ? item.output.slice(0, footer.index).trim() : item.output.trim();
  const status = item.status === "running" ? (took ? "working on their computer" : `waiting for ${person} to take it`) : item.status === "failed" ? "did not report back" : "reported back";
  return (
    <div className={styles.row}>
      <PersonAvatar seed={person} />
      <div className={styles.teammate}>
        <div className={styles.teammateHead}>
          <b>
            {person}'s {agent}
          </b>
          <span className="muted">{status}</span>
        </div>
        <p className={styles.teammateTask} title={task}>
          {task}
        </p>
        {item.status === "running" && steps.length > 0 ? (
          <ol className={styles.teammateSteps}>
            {steps.slice(-3).map((line, index) => (
              <li key={`${steps.length}-${index}`}>{line}</li>
            ))}
          </ol>
        ) : null}
        {item.status === "ok" && report ? (
          <div className={styles.bubble}>
            <Markdown text={report} />
          </div>
        ) : null}
        {item.status === "failed" ? <p className="muted">{report.replace(/^Error:\s*/, "")}</p> : null}
      </div>
    </div>
  );
}
