import { describe, expect, it } from "vitest";
import { railTrouble, showsRail } from "../src/lib/orgRail";

describe("the organizations rail", () => {
  it("shows for a linked account before the hub has answered", () => {
    expect(showsRail(true, null)).toBe(true);
  });
  it("shows for a linked account with no organizations", () => {
    expect(showsRail(true, [])).toBe(true);
  });
  it("stays away from a computer that is not linked", () => {
    expect(showsRail(false, null)).toBe(false);
  });
  it("says why the list is missing when the hub refused", () => {
    expect(railTrouble(true, null, new Error("sign this computer in with plural login"))).toBe("sign this computer in with plural login");
  });
  it("names a hub that did not answer when the error says nothing", () => {
    expect(railTrouble(true, null, new Error(""))).toBe("the hub did not answer");
  });
  it("says nothing while the first answer is on its way", () => {
    expect(railTrouble(true, null, null)).toBeNull();
  });
  it("says nothing once a list is held, even if the last ask failed", () => {
    expect(railTrouble(true, [], new Error("the hub did not answer"))).toBeNull();
  });
  it("says nothing to a computer that is not linked", () => {
    expect(railTrouble(false, null, new Error("x"))).toBeNull();
  });
});
