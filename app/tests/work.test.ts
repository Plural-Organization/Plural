import { expect, test } from "vitest";
import { toolKind, workSummary } from "../src/lib/work";

test("a run of calls reads as one line, in the order the kinds first came", () => {
  expect(workSummary(["bash", "read", "bash", "context_search", "grep", "grep", "edit"])).toBe(
    "Ran 2 commands, read 1 file, checked the team's pages, searched 2 times, edited 1 file",
  );
  expect(workSummary(["read"])).toBe("Read 1 file");
  expect(workSummary(["mcp__github__get_issue", "web_fetch"])).toBe("Used 1 tool, opened 1 web page");
  expect(toolKind("apply_patch")).toBe("edit");
});
