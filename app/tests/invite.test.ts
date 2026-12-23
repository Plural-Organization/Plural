import { HubError } from "@plural/client";
import { expect, test, vi } from "vitest";

vi.mock("~/platform", () => ({ reason: (error: Error) => error.message, shell: () => ({ can: {} }) }));
vi.mock("~/i18n", async () => ({ lang: () => "en", ...(await import("./i18nMock.ts")) }));
const { untilAnswered, whyNotJoined } = await import("../src/state/invite.ts");

test("a hub that is away for a moment is asked again: in time, and when the window is back", async () => {
  vi.useFakeTimers();
  const page = new EventTarget() as unknown as Window;
  const away = new HubError(0, "unreachable", "away");
  const ask = vi.fn<() => Promise<string>>().mockRejectedValue(away);
  const answered = vi.fn();
  untilAnswered(ask, answered, () => true, page);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(ask).toHaveBeenCalledTimes(2);
  ask.mockResolvedValue("Orbit");
  page.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(answered.mock.calls).toEqual([["Orbit"]]);
  page.dispatchEvent(new Event("online"));
  expect(ask).toHaveBeenCalledTimes(3);

  const over = vi.fn<() => Promise<string>>().mockRejectedValue(new HubError(404, "invalid_invite", "no"));
  untilAnswered(over, answered, () => false, page);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(over).toHaveBeenCalledTimes(1);
  vi.useRealTimers();
});

test("a full organization says what to ask for", () => {
  expect(whyNotJoined(new HubError(409, "contributor_limit", "the organization has reached its contributor limit"))).toContain("guest link");
});
