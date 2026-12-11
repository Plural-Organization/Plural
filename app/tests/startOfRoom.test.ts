// A room is at its start until something is said in it. A file attached on the way to the first prompt is not that.
import { ATTACHED_NOTICE, type FeedItem } from "@plural/client";
import { expect, test } from "vitest";
import { atStart } from "../src/lib/startOfRoom";

const banner: FeedItem = { kind: "banner", id: "b", room: "r_1", version: "0", guestLink: null };
const attached: FeedItem = { kind: "notice", id: "n1", tone: "dim", text: "Alia attached plan.pdf", code: ATTACHED_NOTICE };
const policy: FeedItem = { kind: "notice", id: "n2", tone: "dim", text: "permission mode: plan" };

test("a room with only the banner is at its start once the host has sent what it has", () => {
  expect(atStart([banner], false, true)).toBe(true);
  expect(atStart([banner], false, false)).toBe(false);
  expect(atStart([banner], true, true)).toBe(false);
});

test("a file attached before the first prompt does not end the start", () => {
  expect(atStart([banner, attached], false, true)).toBe(true);
  expect(atStart([banner, attached, { ...attached, id: "n3", text: "Alia attached b.png" }], false, true)).toBe(true);
});

test("any other line, and anything said, does", () => {
  expect(atStart([banner, policy], false, true)).toBe(false);
  expect(atStart([banner, attached, policy], false, true)).toBe(false);
  const said: FeedItem = { kind: "user", id: "u1", participantId: "p_1", name: "Alia", role: "participant", viaProposal: false, text: "hi" };
  expect(atStart([banner, attached, said], false, true)).toBe(false);
});
