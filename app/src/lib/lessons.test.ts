import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { afterWait, finishLesson, firstLesson, lessonAfter, LESSONS, lessonsDone, lessonsFor } from "./lessons";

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
    for (const mark of new Set(LESSONS.flatMap((lesson) => lesson.steps.flatMap((step) => [step.mark, ...(step.wait ?? []).flatMap((wait) => wait.at.map((way) => way.mark))])))) expect(source.includes(`data-tour="${mark}"`) || source.includes(`? "${mark}" : `), mark).toBe(true);
  });
  it("always points at something while a step's button may be missing", () => {
    const stuck = LESSONS.flatMap((lesson) => lesson.steps.filter((step) => !["home", "plans"].includes(step.at))).filter((step) => step.mark !== "new" && (step.wait?.at(-1)?.at.length ?? 0) === 0);
    expect(stuck).toEqual([]);
  });
  it("skips only what needs the thing that is skipped", () => {
    const steps = (id: string) => LESSONS.find((lesson) => lesson.id === id)!.steps;
    const [task, result, handover] = [steps("task"), steps("result"), steps("handover")];
    const session = task[1]!.wait![0]!;
    expect(afterWait(task, 1, session)).toBeNull();
    // The details are inside a session, so without one there is no going on to them.
    expect(afterWait(result, 0, session)).toBeNull();
    expect(afterWait(handover, 0, session)).toBeNull();
    // With a session open, only the closed changes are skipped.
    expect(afterWait(result, 0, result[0]!.wait![0]!)).toBe(1);
  });
  it("goes through all that is not done, and through all again when everything is", () => {
    const ids = LESSONS.map((lesson) => lesson.id);
    expect(firstLesson(LESSONS, [])?.id).toBe("places");
    expect(firstLesson(LESSONS, ["places"])?.id).toBe("task");
    expect(lessonAfter(LESSONS, "places", ["places", "task"])?.id).toBe("result");
    expect(lessonAfter(LESSONS, "plans", [])).toBeNull();
    expect(firstLesson(LESSONS, ids)?.id).toBe("places");
    expect(lessonAfter(LESSONS, "places", ids)?.id).toBe("task");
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
