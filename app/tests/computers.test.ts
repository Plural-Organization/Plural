// The computers this browser controls: a pairing link on its way through sign-in, and the list of paired computers.
import { beforeEach, describe, expect, test, vi } from "vitest";
import { deviceName, forgetComputer, forgetPairing, pairedComputers, pendingPairing, rememberComputer, takePairing } from "../src/shell/computers.ts";

const computer = (machine: string, name = machine) => ({ machine, key: `key-${machine}`, relay: "wss://relay.example", name });

function stubStorage(): void {
  for (const name of ["localStorage", "sessionStorage"]) {
    const data = new Map<string, string>();
    vi.stubGlobal(name, {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    });
  }
}

beforeEach(() => {
  stubStorage();
  forgetPairing();
});

describe("takePairing", () => {
  test("keeps the fragment for this tab and takes it out of the address", () => {
    const replaceState = vi.fn();
    takePairing({ hash: "#pair=abc", pathname: "/app/", search: "?x=1" }, { replaceState });
    expect(pendingPairing()).toBe("#pair=abc");
    expect(replaceState).toHaveBeenCalledWith(null, "", "/app/?x=1");
  });

  test("leaves any other fragment alone", () => {
    const replaceState = vi.fn();
    takePairing({ hash: "#other", pathname: "/", search: "" }, { replaceState });
    expect(pendingPairing()).toBeNull();
    expect(replaceState).not.toHaveBeenCalled();
  });

  test("forgets it once used", () => {
    takePairing({ hash: "#pair=abc", pathname: "/", search: "" }, { replaceState: vi.fn() });
    forgetPairing();
    expect(pendingPairing()).toBeNull();
  });

  test("still has it when the browser keeps nothing", () => {
    vi.stubGlobal("sessionStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
      setItem: () => {
        throw new Error("blocked");
      },
      removeItem: () => {
        throw new Error("blocked");
      },
    });
    takePairing({ hash: "#pair=abc", pathname: "/", search: "" }, { replaceState: vi.fn() });
    expect(pendingPairing()).toBe("#pair=abc");
  });
});

describe("paired computers", () => {
  test("the newest comes first and a computer is kept once", () => {
    rememberComputer(computer("a"));
    rememberComputer(computer("b"));
    rememberComputer(computer("a", "renamed"));
    expect(pairedComputers().map((item) => [item.machine, item.name])).toEqual([["a", "renamed"], ["b", "b"]]);
  });

  test("forgetting one leaves the others", () => {
    rememberComputer(computer("a"));
    rememberComputer(computer("b"));
    expect(forgetComputer("a").map((item) => item.machine)).toEqual(["b"]);
  });

  test("ignores a list that is damaged", () => {
    localStorage.setItem("plural.computers", '[{"machine":1},"x"]');
    expect(pairedComputers()).toEqual([]);
    localStorage.setItem("plural.computers", "{");
    expect(pairedComputers()).toEqual([]);
  });
});

test("a device is named after its system and browser", () => {
  expect(deviceName("Mozilla/5.0 (iPhone; CPU iPhone OS 17) AppleWebKit Safari/605")).toBe("iPhone · Safari");
  expect(deviceName("Mozilla/5.0 (Windows NT 10) Chrome/120 Edg/120")).toBe("Windows · Chrome");
  expect(deviceName("curl")).toBe("Browser");
});
