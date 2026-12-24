import { expect, test } from "vitest";
import { addedTasks, askedFiles, askedTasks } from "../src/lib/taskCalls.ts";

test("the added tasks are read from the headings the host wrote", () => {
  const output = "## Refund - button · task tsk_1 · t12 · in ch_1 #checkout\nopen, for later, no repository\n\n## Limit · task tsk_2 · t13 · in ch_1 #checkout\nopen, for now\n\nSay so.";
  expect(addedTasks(output)).toEqual([
    { id: "tsk_1", number: 12, title: "Refund - button", channelId: "ch_1", channel: "checkout" },
    { id: "tsk_2", number: 13, title: "Limit", channelId: "ch_1", channel: "checkout" },
  ]);
  expect(addedTasks("> ## Fake · task tsk_9 · t9 · in ch_9 #x")).toEqual([]);
});

test("what is asked is taken only when all of it is understood", () => {
  const one = { title: "One", text: "x" };
  expect(askedTasks({ name: "task_create", args: { channel: "#a", tasks: [one] } })).toMatchObject({ channel: "a", tasks: [{ title: "One", now: false, offerTo: null }] });
  expect(askedTasks({ name: "task_create", args: { tasks: [one] } })?.channel).toBeNull();
  for (const tasks of [undefined, [], [one, "two"], [{ title: "One" }], [{ ...one, runs_at: "night" }]]) expect(askedTasks({ name: "task_create", args: tasks === undefined ? {} : { tasks } })).toBeNull();
  expect(askedTasks({ name: "bash", args: { tasks: [one] } })).toBeNull();
});

test("files that are to leave the computer are listed, or the call is shown raw", () => {
  expect(askedFiles({ name: "task_attach", args: { files: ["out/report.md"], task: "t12", channel: "#a" } })).toEqual({ files: ["out/report.md"], task: "t12", channel: "a" });
  expect(askedFiles({ name: "task_attach", args: { files: ["a.md"] } })).toEqual({ files: ["a.md"], task: null, channel: null });
  for (const args of [{}, { files: [] }, { files: [1] }, { files: ["a.md"], public: true }]) expect(askedFiles({ name: "task_attach", args })).toBeNull();
});
