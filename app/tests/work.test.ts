import { describe, expect, it, test, vi } from "vitest";
import { toolKind, workSummary } from "../src/lib/work";

vi.mock("~/i18n", async () => ({ t: (await import("./i18nMock")).t }));
import { asPluralTool, changedFiles, importedFrom, isNoise, patchDiff, summary, verb } from "../src/components/chat/work";

const step = (name: string, args: Record<string, unknown> = {}, status: "ok" | "failed" | "running" = "ok") => ({ call: { name, args }, status });
// A tool item as an older import wrote it: the other agent's own name and arguments.
const raw = (name: string, args: Record<string, unknown>, subject = "") => ({ call: { name, args, subject }, status: "ok" as const, diff: null });

const SCRIPT = `const r = await Promise.allSettled([
  tools.exec_command({cmd:"rg -n 'login' src",workdir:"/w"}),
  tools.exec_command({cmd:'npm test'})
]); text(JSON.stringify(r));`;
const PATCH = "*** Begin Patch\n*** Update File: src/theme.js\n@@ export\n const a = 1;\n-const dark = false;\n+const dark = true;\n*** Add File: src/dark.css\n+body {}\n*** End Patch";

describe("work", () => {
  it("names a call by what it does, in the tense of where it is", () => {
    expect(verb("bash", true)).toBe("Running");
    expect(verb("bash", false)).toBe("Ran");
    expect(verb("read", false)).toBe("Read");
    expect(verb("mcp_tracker", false)).toBe("mcp_tracker");
  });

  it("folds a finished block into one line, by kind", () => {
    expect(summary([step("read"), step("read"), step("grep"), step("edit"), step("bash"), step("mcp_x")])).toBe("Read 2 files, searched 1 time, changed 1 file, ran 1 command, 1 other call");
    expect(summary([step("bash")])).toBe("Ran 1 command");
    expect(summary([step("web_fetch"), step("web_fetch")])).toBe("Fetched 2 pages");
    expect(summary([step("edit", { path: "a.ts" }), step("bash")], { besidesEdits: true })).toBe("Ran 1 command");
  });

  it("leaves out calls that only wait", () => {
    expect(isNoise(step("TaskStop").call)).toBe(true);
    expect(isNoise(step("sleep").call)).toBe(true);
    expect(isNoise(step("bash", { command: "sleep 30" }).call)).toBe(true);
    expect(isNoise(step("bash", { command: "sleep 30 && npm test" }).call)).toBe(false);
    expect(isNoise(step("read").call)).toBe(false);
  });

  it("reads an older import's foreign calls as Plural's own, with no other calls left", () => {
    const items = [
      raw("exec", { input: SCRIPT }, "const r = await Promise.allSettled(["),
      raw("exec", { input: 'const r = await tools.web__run({search_query:[{q:"css dark mode"}]});' }),
      raw("apply_patch", { input: PATCH }),
      raw("MultiEdit", { file_path: "src/a.py", edits: [] }),
      raw("NotebookEdit", { notebook_path: "n.ipynb", new_source: "x" }),
      raw("WebFetch", { url: "https://example.com" }),
      raw("WebSearch", { query: "slots" }),
      raw("Bash", { command: "ls" }),
    ].map(asPluralTool);
    expect(items.map((item) => [item.call.name, item.call.subject])).toEqual([
      ["bash", "rg -n 'login' src"],
      ["web_search", "css dark mode"],
      ["edit", "src/theme.js, src/dark.css"],
      ["edit", "src/a.py"],
      ["edit", "n.ipynb"],
      ["web_fetch", "https://example.com"],
      ["web_search", "slots"],
      ["bash", "ls"],
    ]);
    expect(items[0]!.call.args).toEqual({ command: "rg -n 'login' src\nnpm test" });
    expect(items[2]!.diff).toContain("-const dark = false;\n+const dark = true;");
    expect(summary(items)).not.toContain("other");
    expect(changedFiles(items)).toEqual(["theme.js", "dark.css", "a.py", "n.ipynb"]);
  });

  // As Codex code mode really writes them (from local logs): the patch is a positional string or
  // a constant, keys may be quoted, and one script may both edit and run.
  it("reads a code-mode edit as an edit in every real form", () => {
    const patch = "*** Begin Patch\n*** Update File: src/a.py\n@@\n x = 1\n\n-y = 2\n+y = 3\n*** End Patch";
    const forms = [
      `text(await tools.apply_patch(${JSON.stringify(patch)}));`,
      `const patch = \`${patch}\`;\ntext(await tools.apply_patch(patch));`,
      `const patch = ${JSON.stringify(patch)};\nawait tools.apply_patch(patch);\nawait tools.exec_command({"cmd":"npm test"});`,
      `await tools.exec_command({"cmd":${JSON.stringify(`apply_patch <<'EOF'\n${patch}\nEOF`)}});`,
    ];
    for (const input of forms) {
      const item = asPluralTool(raw("exec", { input }));
      expect([item.call.name, item.call.subject]).toEqual(["edit", "src/a.py"]);
      expect(item.diff).toContain("@@ -1,3 +1,3 @@\n x = 1\n \n-y = 2\n+y = 3");
    }
  });

  it("reads quoted keys, page fetches and polls of code mode", () => {
    expect(asPluralTool(raw("exec", { input: 'await tools.exec_command({"cmd":"ls -la","workdir":"/w"})' })).call).toMatchObject({ name: "bash", subject: "ls -la" });
    expect(asPluralTool(raw("exec", { input: 'await tools.web__run({open:[{"ref_id":"https://example.com/a"}]})' })).call).toMatchObject({ name: "web_fetch", subject: "https://example.com/a" });
    const poll = asPluralTool(raw("exec", { input: "await tools.write_stdin({session_id:3,chars:''})" }));
    expect(isNoise(poll.call)).toBe(true);
  });

  it("reads a sub-agent of Claude Code or Codex as Plural's sub-agent", () => {
    const task = asPluralTool(raw("Task", { description: "Find callers", prompt: "…", subagent_type: "Explore" }));
    expect(task.call).toMatchObject({ name: "agent", args: { task: "Find callers", agent: "Explore" }, subject: "Find callers" });
  });

  it("hands back the same item for a call that is Plural's own, and one object per item", () => {
    const own = raw("bash", { command: "ls" }, "ls");
    expect(asPluralTool(own)).toBe(own);
    const foreign = raw("WebFetch", { url: "u" });
    expect(asPluralTool(foreign)).toBe(asPluralTool(foreign));
  });

  it("makes a Codex patch a unified diff", () => {
    const { files, diff } = patchDiff(PATCH);
    expect(files).toEqual(["src/theme.js", "src/dark.css"]);
    expect(diff).toBe("--- a/src/theme.js\n+++ b/src/theme.js\n@@ -1,2 +1,2 @@\n const a = 1;\n-const dark = false;\n+const dark = true;\n--- /dev/null\n+++ b/src/dark.css\n@@ -0,0 +1,1 @@\n+body {}\n");
  });

  it("finds the note of an imported session", () => {
    expect(importedFrom("[Continued from Claude Code]\n\nFix the login")).toEqual({ agent: "Claude Code", copiedAt: null, leftOut: 0, text: "Fix the login" });
    expect(importedFrom("[Continued from Codex; its first 3 exchanges were left out]\n\nHi")).toEqual({ agent: "Codex", copiedAt: null, leftOut: 3, text: "Hi" });
    expect(importedFrom("[Continued from Codex; a copy as of 2026-12-09T14:20+00:00; its first 12 exchanges were left out]\n\nHi")).toEqual({
      agent: "Codex",
      copiedAt: "2026-12-09T14:20+00:00",
      leftOut: 12,
      text: "Hi",
    });
    expect(importedFrom("Fix the login")).toBeNull();
  });
});


test("a run of calls reads as one line, in the order the kinds first came", () => {
  expect(workSummary(["bash", "read", "bash", "context_search", "grep", "grep", "edit"])).toBe(
    "Ran 2 commands, read 1 file, checked the team's pages, searched 2 times, edited 1 file",
  );
  expect(workSummary(["read"])).toBe("Read 1 file");
  expect(workSummary(["mcp__github__get_issue", "web_fetch"])).toBe("Used 1 tool, opened 1 web page");
  expect(toolKind("apply_patch")).toBe("edit");
});
