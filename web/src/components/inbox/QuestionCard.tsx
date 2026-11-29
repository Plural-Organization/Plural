import { Input } from "@heroui/react";
import { useState } from "react";
import { answerQuestion, participantName, questionAnswer, type Command, type QuestionView, type SessionState } from "@plural/client";
import { Action } from "./Action";
import styles from "./Inbox.module.css";

interface QuestionCardProps {
  question: QuestionView;
  state: SessionState;
  meId: string | null;
  send: (command: Command) => void;
}

// The agent stopped to ask. Each question takes one option (or several when it says so), or the
// person's own words; Send answers them all, Skip lets the agent go on with its own judgment.
export function QuestionCard({ question, state, meId, send }: QuestionCardProps) {
  const [picked, setPicked] = useState<string[][]>(() => question.items.map(() => []));
  const [typed, setTyped] = useState<string[]>(() => question.items.map(() => ""));
  const answers = question.items.map((item, index) => questionAnswer(item, picked[index] ?? [], typed[index] ?? ""));
  const ready = answers.every((answer) => answer !== "");
  const toggle = (index: number, label: string, multi: boolean) =>
    setPicked((current) => current.map((chosen, at) => (at !== index ? chosen : multi ? (chosen.includes(label) ? chosen.filter((item) => item !== label) : [...chosen, label]) : [label])));
  const forMe = question.asked_of === meId;
  return (
    <form
      className={`${styles.card} ${styles.question}`}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) send(answerQuestion(question.id, answers));
      }}
    >
      <div className={styles.head}>
        <span>
          The agent asks <b>{forMe ? "you" : participantName(state, question.asked_of)}</b>
        </span>
        <span className="muted">it waits for the answer</span>
      </div>
      <div className={styles.body}>
        {question.items.map((item, index) => (
          <fieldset key={index} className={styles.ask}>
            <legend className={styles.askTitle}>
              {item.header ? <span className={styles.tag}>{item.header}</span> : null}
              {item.question}
            </legend>
            <div className={styles.options} role={item.multi_select ? "group" : "radiogroup"}>
              {item.options.map((option) => {
                const on = (picked[index] ?? []).includes(option.label);
                return (
                  <button
                    key={option.label}
                    type="button"
                    role={item.multi_select ? "checkbox" : "radio"}
                    aria-checked={on}
                    className={styles.option}
                    data-on={on || undefined}
                    onClick={() => toggle(index, option.label, item.multi_select)}
                  >
                    <span className={styles.optionLabel}>{option.label}</span>
                    {option.description ? <span className={styles.optionNote}>{option.description}</span> : null}
                  </button>
                );
              })}
            </div>
            <Input
              aria-label={`Your own answer to: ${item.question}`}
              placeholder="Or write your own answer"
              value={typed[index] ?? ""}
              onChange={(event) => setTyped((current) => current.map((text, at) => (at === index ? event.target.value : text)))}
              className="min-w-0"
            />
          </fieldset>
        ))}
      </div>
      <div className={styles.actions}>
        <Action tone="primary" type="submit">
          {ready ? "send" : question.items.length > 1 ? "answer each question" : "pick an answer"}
        </Action>
        <Action onPress={() => send(answerQuestion(question.id, null))}>skip</Action>
      </div>
    </form>
  );
}
