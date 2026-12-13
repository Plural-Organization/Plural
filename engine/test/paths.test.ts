import { describe, expect, test } from "bun:test";
import { homedir } from "node:os";
import { join } from "node:path";
import { dataDir } from "../src/paths";

describe("the data folder", () => {
  test("it is PLURAL_DATA_DIR when set and ~/.plural otherwise", () => {
    expect(dataDir({ PLURAL_DATA_DIR: "/data/plural" })).toBe("/data/plural");
    expect(dataDir({})).toBe(join(homedir(), ".plural"));
  });
});
