// Which events of a repository suggest tasks (ADR 0061): what the switches ask the hub for, and what is left to do by hand.
import type { TaskWatch } from "@plural/client";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { OnGitHub, Repo } from "../src/components/hub/tasks/EventsDialog.tsx";
import { eventsOf, githubName, putOf, sameEvents } from "../src/lib/taskEvents.ts";

vi.mock("~/platform", () => ({ reason: String, folderName: String, daemon: () => ({}), shell: () => ({ kind: "desktop", can: {} }) }));
vi.mock("~/i18n", () => ({ t: (text: string, values: Record<string, unknown> = {}) => text.replace(/\{(\w+)\}/g, (_, name: string) => String(values[name])), lang: () => "en" }));

const REPO = "github.com/acme/shop";
const watch: TaskWatch = { id: "wat_1", channel_id: "ch_1", repo: REPO, checks: true, issues: true, label: "bug", language: "ru", created_by: "a_me", created_at: "2026-12-24T08:00:00Z", heard_at: null };

test("only repositories on GitHub have events", () => {
  expect([REPO, "gitlab.com/acme/shop", "github.com/acme"].map(githubName)).toEqual(["acme/shop", null, null]);
});

test("the switches ask for what they show, and for nothing when all are off", () => {
  expect(putOf(REPO, { checks: false, issues: true, label: " bug " }, "kk")).toEqual({ repo: REPO, checks: false, issues: true, label: "bug", language: "kk" });
  // A label left behind by a switch that is off now is not sent: the hub refuses it.
  expect(putOf(REPO, { checks: true, issues: false, label: "bug" }, "en")?.label).toBeNull();
  expect(putOf(REPO, { checks: false, issues: false, label: "bug" }, "en")).toBeNull();
  expect(sameEvents(eventsOf(watch), { checks: true, issues: true, label: "bug " })).toBe(true);
  expect(sameEvents(eventsOf(watch), eventsOf(undefined))).toBe(false);
});

test("a repository says whether GitHub has sent anything", () => {
  const shown = (kept: TaskWatch | undefined) => renderToStaticMarkup(<Repo repo={REPO} kept={kept} events={eventsOf(kept)} disabled={false} onChange={() => undefined} />);
  expect(shown(undefined)).toContain("events are off");
  expect(shown(undefined)).not.toContain("Only with the label");
  expect(shown(watch)).toContain("nothing from GitHub yet");
  expect(shown(watch)).toContain("Only with the label");
  expect(shown({ ...watch, heard_at: "2026-12-24T08:00:00Z" })).toContain("last event ");
});

test("by hand: the address to copy, and a secret that is not on screen", () => {
  const html = renderToStaticMarkup(<OnGitHub repo={REPO} hook={{ url: "https://hub.example/webhooks/github/wat_1", secret: "s3cret-s3cret-s3cret", events: ["issues"], page: "https://github.com/acme/shop/settings/hooks/new" }} />);
  expect(html).toContain("https://hub.example/webhooks/github/wat_1");
  expect(html).toContain('href="https://github.com/acme/shop/settings/hooks/new"');
  expect(html).not.toContain("s3cret");
});
