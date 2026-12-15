import { afterEach, describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { hostCommand } from "../src/host-process";
import { dataDir } from "../src/paths";

describe("the data folder", () => {
  test("it is PLURAL_DATA_DIR when set and ~/.plural otherwise", () => {
    expect(dataDir({ PLURAL_DATA_DIR: "/data/plural" })).toBe("/data/plural");
    expect(dataDir({})).toBe(join(homedir(), ".plural"));
  });
});

describe("the host's command", () => {
  const before = process.env["PLURAL_HOST_CMD"];
  afterEach(() => {
    if (before === undefined) delete process.env["PLURAL_HOST_CMD"];
    else process.env["PLURAL_HOST_CMD"] = before;
  });

  test("it is plural from PATH when nothing is set", () => {
    delete process.env["PLURAL_HOST_CMD"];
    expect(hostCommand(() => false)).toEqual(["plural"]);
  });

  test("a program and the words before its arguments are split", () => {
    process.env["PLURAL_HOST_CMD"] = "uv run  plural";
    expect(hostCommand(() => false)).toEqual(["uv", "run", "plural"]);
  });

  test("a path with a space in it is one program when a file is there", () => {
    const installed = "C:\\Users\\Dana Smith\\AppData\\Local\\Programs\\Plural\\resources\\plural\\plural.exe";
    process.env["PLURAL_HOST_CMD"] = installed;
    expect(hostCommand((path) => path === installed)).toEqual([installed]);
  });
});
