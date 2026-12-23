import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { finishLesson, LESSONS, lessonsDone, lessonsFor } from "./lessons";

const ids = (who: Parameters<typeof lessonsFor>[0]) => lessonsFor(who).map((lesson) => lesson.id);
const steps = (who: Parameters<typeof lessonsFor>[0], id: string) => lessonsFor(who).find((lesson) => lesson.id === id)!.steps.map((step) => step.mark);

describe("lessons", () => {
  it("leaves out what needs an agent where none runs", () => {
    expect(ids({ hosts: false, desktop: false, organizations: 1, manages: true })).toEqual(["places", "organization", "channel", "plans"]);
    expect(steps({ hosts: false, desktop: false, organizations: 1, manages: true }, "channel")).toEqual(["channels"]);
    expect(ids({ hosts: true, desktop: true, organizations: 0, manages: false })).toHaveLength(LESSONS.length);
  });
  it("promises no terminal and no changes in a browser", () => {
    expect(steps({ hosts: true, desktop: false, organizations: 0, manages: false }, "result")).toEqual(["preview"]);
  });
  it("shows of the plans only what is on their page for this person", () => {
    expect(steps({ hosts: true, desktop: true, organizations: 0, manages: false }, "plans")).toEqual(["plans", "plans-price"]);
    expect(steps({ hosts: true, desktop: true, organizations: 2, manages: false }, "plans")).toEqual(["plans", "plans-total", "plans-list"]);
    expect(steps({ hosts: true, desktop: true, organizations: 2, manages: true }, "plans")).toContain("plans-people");
  });
  it("points only at marks the app has", () => {
    const root = new URL("../components/", import.meta.url);
    const source = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => file.endsWith(".tsx")).map((file) => readFileSync(new URL(file, root), "utf8")).join("\n");
    for (const mark of new Set(LESSONS.flatMap((lesson) => lesson.steps.map((step) => step.mark)))) expect(source.includes(`data-tour="${mark}"`) || source.includes(`? "${mark}" : undefined}`), mark).toBe(true);
  });
  it("keeps what is done once, and reads nothing from a broken store", () => {
    const data = new Map<string, string>();
    const store = { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value) };
    finishLesson("task", store);
    finishLesson("task", store);
    expect(lessonsDone(store)).toEqual(["task"]);
    expect(lessonsDone({ getItem: () => "{", setItem: () => undefined })).toEqual([]);
  });
});
