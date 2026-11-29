import { beforeEach, describe, expect, test, vi } from "vitest";
import { deviceName, forgetComputer, forgetPairing, pairedComputers, pendingPairing, rememberComputer, takePairing } from "./computers";

function memory(): Storage {
  const kept = new Map<string, string>();
  return {
    getItem: (key: string) => kept.get(key) ?? null,
    setItem: (key: string, value: string) => void kept.set(key, value),
    removeItem: (key: string) => void kept.delete(key),
  } as Storage;
}

beforeEach(() => {
  vi.stubGlobal("localStorage", memory());
  vi.stubGlobal("sessionStorage", memory());
  forgetPairing();
});

describe("a pairing link", () => {
  test("leaves the address and waits in the tab", () => {
    const replaceState = vi.fn();
    takePairing({ hash: "#pair=secret", pathname: "/app", search: "?x=1" }, { replaceState });
    expect(replaceState).toHaveBeenCalledWith(null, "", "/app?x=1");
    expect(pendingPairing()).toBe("#pair=secret");
    forgetPairing();
    expect(pendingPairing()).toBeNull();
  });

  test("is the only fragment taken", () => {
    const replaceState = vi.fn();
    takePairing({ hash: "#other", pathname: "/app", search: "" }, { replaceState });
    expect(replaceState).not.toHaveBeenCalled();
    expect(pendingPairing()).toBeNull();
  });
});

describe("the computers this browser controls", () => {
  const computer = { machine: "m_1", key: "k", relay: "wss://relay.example", name: "mac" };

  test("are kept once each, without a pairing secret", () => {
    rememberComputer({ ...computer, secret: "s" } as typeof computer);
    rememberComputer({ ...computer, name: "renamed" });
    expect(pairedComputers()).toEqual([{ ...computer, name: "renamed" }]);
    expect(forgetComputer("m_1")).toEqual([]);
  });

  test("survive a damaged list", () => {
    localStorage.setItem("plural.computers", "{");
    expect(pairedComputers()).toEqual([]);
  });

  test("name the device by its system and browser", () => {
    expect(deviceName("Mozilla/5.0 (iPhone; CPU) AppleWebKit Version/18 Safari/604")).toBe("iPhone · Safari");
  });
});
