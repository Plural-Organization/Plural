import { afterEach, describe, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { ToolCallView } from "@plural/client";
import { App } from "../src/App";
import { DEFAULT_SETTINGS, type Settings } from "@plural/engine/settings";
import { ALIA, CALL, FakeSession, GUEST, HOST } from "./support/fake-session";

type Setup = Awaited<ReturnType<typeof testRender>>;

const tick = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function session(role: "host" | "participant" | "viewer" = "host"): FakeSession {
  const fake = new FakeSession();
  const me = role === "host" ? HOST : { ...ALIA, role };
  fake.emit({ type: "session.welcome", room: "r_1", token: "t", participant: me, base_policy: [], agent: "demo agent (scripted)" });
  fake.emit({ type: "participant.joined", participant: HOST });
  if (role !== "host") {
    fake.emit({ type: "participant.joined", participant: me });
  }
  return fake;
}

function feedText(fake: FakeSession): string {
  return JSON.stringify(fake.projection.state.transcript);
}

const open: Setup[] = [];
afterEach(() => {
  while (open.length > 0) {
    open.pop()?.renderer.destroy();
  }
});

async function mount(fake: FakeSession, width = 120, height = 36): Promise<Setup> {
  const setup = await testRender(
    <App client={fake} room="r_1" version="0.2.0" guestLink="ws://h/r_1?invite=x" onQuit={() => undefined} />,
    { width, height },
  );
  open.push(setup);
  await setup.renderOnce();
  return setup;
}

async function frame(setup: Setup, includes: string, timeout = 3000): Promise<string> {
  const deadline = Date.now() + timeout;
  for (;;) {
    await setup.renderOnce();
    const text = setup.captureCharFrame();
    if (text.includes(includes)) {
      return text;
    }
    if (Date.now() > deadline) {
      throw new Error(`"${includes}" never appeared in:\n${text}`);
    }
    await tick(25);
  }
}

describe("App", () => {
  test("shows the banner, the participants panel and the composer", async () => {
    const setup = await mount(session());
    const text = await frame(setup, "Message the agent");
    expect(text).toContain("plural join");
    expect(text).toContain("PARTICIPANTS");
    expect(text).toContain("vlad");
    expect(text).toContain("vlad (host)");
  });

  test("the banner shows the room link and, for a team host, the team link next to it", async () => {
    const setup = await testRender(
      <App
        client={session()}
        room="r_1"
        version="0.2.0"
        guestLink="wss://calm.example.dev/r_1?invite=x"
        teamLink="plural team join tm-abcde-fghj2 --relay wss://calm.example.dev"
        onQuit={() => undefined}
      />,
      { width: 160, height: 36 },
    );
    open.push(setup);
    const text = await frame(setup, "plural team join tm-abcde-fghj2");
    expect(text).toMatch(/room\s+plural join "wss:\/\/calm\.example\.dev\/r_1\?invite=x"/);
    expect(text).toMatch(/team\s+plural team join/);
    expect(text).toContain("plural team join tm-abcde-fghj2 --relay wss://calm.example.dev");
  });

  test("a session that is not a team host has no team link", async () => {
    const text = await frame(await mount(session()), "plural join");
    expect(text).not.toMatch(/team\s+plural team join/);
  });

  test("the splash draws the logo, then opens the session once it is joined", async () => {
    const setup = await testRender(
      <App client={session()} room="r_1" version="0.2.0" guestLink={null} splash onQuit={() => undefined} />,
      { width: 120, height: 40 },
    );
    open.push(setup);
    const logo = await frame(setup, "plural  v0.2.0");
    expect(logo).toContain("▀");
    expect(logo).not.toContain("Message the agent");
    await frame(setup, "Message the agent");
  });

  test("/skills search opens a picker under the composer and enter installs the choice", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/skills search react");
    await setup.mockInput.pressEnter();
    await frame(setup, 'searching for "react"…');
    fake.emit({
      type: "skills.found",
      query: "react",
      hits: [
        { package: "vercel-labs/agent-skills@vercel-react-best-practices", name: "vercel-react-best-practices", installs: 844260 },
        { package: "vercel-labs/agent-skills@vercel-react-native-skills", name: "vercel-react-native-skills", installs: 257068 },
      ],
    });
    const picker = await frame(setup, "skills.sh · react");
    expect(picker).toContain("844K");
    expect(picker).toContain("enter install here");
    expect(feedText(fake)).not.toContain("vercel-react-native-skills");
    await setup.mockInput.pressArrow("down");
    await tick(50);
    await setup.mockInput.pressKey("g", { ctrl: true });
    await frame(setup, "installing vercel-labs/agent-skills@vercel-react-native-skills");
    expect(fake.commands).toEqual([
      { type: "skills.search", query: "react" },
      { type: "skills.install", package: "vercel-labs/agent-skills@vercel-react-native-skills", scope: "global" },
    ]);
    fake.emit({ type: "skills.changed", skills: [{ name: "vercel-react-native-skills", description: "React Native.", scope: "global", builtin: false, hidden: false }], added: ["vercel-react-native-skills"], removed: [] });
    await frame(setup, "✓ vercel-react-native-skills installed");
    await setup.mockInput.typeText("/skills");
    await setup.mockInput.pressEnter();
    await frame(setup, "vercel-react-native-skills  global  React Native.");
  });

  test("/help and /who open in the tray, not in the conversation, and esc closes it", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/who");
    await setup.mockInput.pressEnter();
    expect(await frame(setup, "who · 1 here")).toContain("vlad (you)  host");
    await setup.mockInput.typeText("/help");
    await setup.mockInput.pressEnter();
    const help = await frame(setup, "esc close");
    expect(help).not.toContain("who · 1 here");
    await setup.mockInput.pressEscape();
    await tick(50);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("esc close");
    expect(fake.commands).toEqual([]);
  });

  test("what a plugin shows opens in the tray and stays in the conversation", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "plugin.shown", command: "btw", title: "btw", text: "Overfitting is memorising noise." });
    const text = await frame(setup, "btw · only you see this");
    expect(text).toContain("Overfitting is memorising noise.");
    await setup.mockInput.pressEscape();
    await tick(50);
    await setup.renderOnce();
    const after = setup.captureCharFrame();
    expect(after).not.toContain("esc close");
    expect(after).toContain("from /btw · only you see this");
  });

  test("a plugin's question opens in the tray and the answer goes back to the host", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "plugin.asked", ask_id: "pq1", command: "deploy", kind: "select", title: "where to?", options: ["staging", "prod"], default: "" });
    expect(await frame(setup, "/deploy asks")).toContain("where to?");
    setup.mockInput.pressArrow("down");
    await tick(20);
    setup.mockInput.pressEnter();
    await tick(50);
    fake.emit({ type: "plugin.asked", ask_id: "pq2", command: "deploy", kind: "input", title: "tag", options: [], default: "v1" });
    await frame(setup, "tag");
    setup.mockInput.pressEnter();
    await tick(50);
    fake.emit({ type: "plugin.asked", ask_id: "pq3", command: "deploy", kind: "confirm", title: "sure?", options: ["yes", "no"], default: "" });
    await frame(setup, "sure?");
    setup.mockInput.pressEscape();
    await tick(50);
    expect(fake.commands).toEqual([
      { type: "plugin.answer", ask_id: "pq1", value: "prod" },
      { type: "plugin.answer", ask_id: "pq2", value: "v1" },
      { type: "plugin.answer", ask_id: "pq3", value: null },
    ]);
  });

  test("clicking the composer takes the keys back from the inbox", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({
      type: "approval.requested",
      approval: { id: "ap1", call: CALL, provenance: GUEST, timeout_at: new Date(Date.now() + 60_000).toISOString(), suggested_patterns: [], warnings: [], folder: null },
    });
    await frame(setup, "Approve ");
    await frame(setup, "answer above");
    const text = setup.captureCharFrame().split("\n");
    const row = text.findIndex((line) => line.includes("click or press tab to type"));
    await setup.mockMouse.click(10, row);
    await tick(100);
    await setup.mockInput.typeText("hi");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([{ type: "prompt.submit", text: "hi", delivery: "now" }]);
  });

  test("switching to OAuth hides the context meter and switching back restores it", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "context.usage", context: { tokens: 96000, window: 128000, compact_at: 0.75, parts: [], hit: null } });
    await frame(setup, "96K/128K");
    fake.emit({ type: "agent.changed", agent: "Claude OAuth · claude-haiku-4-5", fast: "" });
    await tick(50);
    await setup.renderOnce();
    const hidden = setup.captureCharFrame();
    expect(hidden).not.toContain("96K/128K");
    expect(hidden).not.toContain("75%");
    expect(hidden.split("\n").find((line) => line.includes("vlad (host)"))).not.toContain("·  /help");
    fake.emit({ type: "agent.changed", agent: "Anthropic · claude-opus-5-5", fast: "" });
    expect(await frame(setup, "96K/128K")).toContain("75%");
  });

  test("everyone sees the context fill up and a compaction squeeze it", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "context.usage", context: { tokens: 96_000, window: 128_000, compact_at: 0.75, parts: [], hit: null } });
    expect(await frame(setup, "75%")).toContain("96K/128K");
    fake.emit({ type: "run.started", run_id: "rc", prompt_id: "", provenance: GUEST });
    fake.emit({ type: "context.compacting", run_id: "rc", tokens_before: 96_000 });
    expect(await frame(setup, "compacting the context")).toContain("96K tokens into a summary");
    fake.emit({ type: "context.compacted", run_id: "rc", summary: "S", tokens_before: 96_000, kept_from: null });
    fake.emit({ type: "context.usage", context: { tokens: 3_000, window: 128_000, compact_at: 0.75, parts: [], hit: null } });
    fake.emit({ type: "run.ended", run_id: "rc", reason: "stop", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }, error: null });
    const done = await frame(setup, "context compacted: 96K tokens summarized");
    expect(done).toContain("2%");
    expect(done).not.toContain("compacting the context");
  });

  test("the prompt being answered stays pinned on top while its reply scrolls by", async () => {
    const fake = session();
    const setup = await mount(fake, 100, 24);
    fake.emit({ type: "prompt.accepted", prompt_id: "pm1", author_id: "p_host", text: "bro which skills do you have?", delivery: "now", provenance: GUEST, attachments: [], via: null, display: null, client_request_id: null });
    const reply = Array.from({ length: 40 }, (_, i) => `- skill number ${i + 1}`).join("\n");
    fake.emit({ type: "message.started", run_id: "r", message_id: "m1" });
    fake.emit({ type: "message.ended", run_id: "r", message_id: "m1", text: reply, thinking: "" });
    const pinned = await frame(setup, "↑ jump");
    const top = pinned.split("\n").slice(0, 3).join("\n");
    expect(top).toContain("bro which skills do you have?");
    const row = pinned.split("\n").findIndex((line) => line.includes("↑ jump"));
    await setup.mockMouse.click(20, row);
    await tick(250);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("↑ jump");
  });

  test("/mcp lists servers live and the host toggles or restarts one from the keyboard", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/mcp add plane npx -y plane-mcp --global");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([{ type: "mcp.add", name: "plane", command: "npx", args: ["-y", "plane-mcp"], url: null, scope: "global" }]);
    fake.emit({ type: "mcp.changed", servers: [{ name: "plane", transport: "stdio", scope: "global", status: "connecting", tools: 0, error: null }] });
    await frame(setup, "connecting…");
    fake.emit({
      type: "mcp.changed",
      servers: [
        { name: "plane", transport: "stdio", scope: "global", status: "ready", tools: 12, error: null },
        { name: "pg", transport: "stdio", scope: "project", status: "failed", tools: 0, error: "command not found: pg-mcp" },
      ],
    });
    const tray = await frame(setup, "mcp · 1/2 connected · 12 tools");
    expect(tray).toContain("failed: command not found: pg-mcp");
    expect(tray).toContain("mcp 1/2 · 12 tools");
    await setup.mockInput.pressEnter();
    await setup.mockInput.pressArrow("down");
    await tick(50);
    await setup.mockInput.pressKey("r", { ctrl: true });
    await tick(100);
    expect(fake.commands.slice(1)).toEqual([
      { type: "mcp.toggle", name: "plane", enabled: false },
      { type: "mcp.restart", name: "pg" },
    ]);
  });

  test("the add-a-server wizard asks only what the preset needs and keeps the token out of history", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/mcp");
    await setup.mockInput.pressEnter();
    await frame(setup, "+ add a server…");
    await setup.mockInput.pressEnter();
    await frame(setup, "add an MCP server");
    await setup.mockInput.pressArrow("down");
    await setup.mockInput.pressArrow("down");
    await tick(50);
    await setup.mockInput.pressEnter();
    await frame(setup, 'enter for "github"');
    await setup.mockInput.pressEnter();
    await frame(setup, "GitHub personal access token");
    await setup.mockInput.typeText("ghp_secret123");
    await setup.mockInput.pressEnter();
    const scope = await frame(setup, "Save for every project");
    expect(scope).toContain("••••••••");
    expect(scope).not.toContain("ghp_secret123");
    await setup.mockInput.pressArrow("down");
    await tick(50);
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([
      {
        type: "mcp.add",
        name: "github",
        url: "https://api.githubcopilot.com/mcp/",
        command: null,
        args: [],
        env: {},
        headers: { Authorization: "Bearer ghp_secret123" },
        scope: "global",
      },
    ]);
    await setup.mockInput.pressEscape();
    await setup.mockInput.pressArrow("up");
    await tick(50);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("ghp_secret123");
  });

  test("a custom command server needs a name and a command", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/mcp");
    await setup.mockInput.pressEnter();
    await setup.mockInput.pressEnter();
    await frame(setup, "Your own command");
    for (let step = 0; step < 9; step += 1) {
      await setup.mockInput.pressArrow("down");
    }
    await tick(50);
    await setup.mockInput.pressEnter();
    await frame(setup, "Name");
    await setup.mockInput.pressEnter();
    await frame(setup, "name is needed");
    await setup.mockInput.typeText("plane");
    await setup.mockInput.pressEnter();
    await frame(setup, "Command that starts it");
    await setup.mockInput.typeText("npx -y @makeplane/plane-mcp-server");
    await setup.mockInput.pressEnter();
    await frame(setup, "Save for this project");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([
      { type: "mcp.add", name: "plane", command: "npx", args: ["-y", "@makeplane/plane-mcp-server"], url: null, env: {}, headers: {}, scope: "project" },
    ]);
  });

  test("a sub-agent shows what it is doing, then which model it used and what it cost", async () => {
    const fake = session();
    const setup = await mount(fake);
    const call = { id: "d1", name: "agent", risk: "read", subject: "explore: where are tokens checked?", args: {} } as const;
    fake.emit({ type: "run.started", run_id: "r", prompt_id: "pm0", provenance: GUEST });
    fake.emit({ type: "tool.started", run_id: "r", call });
    fake.emit({ type: "tool.output", call_id: "d1", chunk: "explore on the fast model\n· grep verify_token\n" });
    const live = await frame(setup, "· grep verify_token");
    expect(live).toContain("Agent(explore: where are tokens checked?)");
    fake.emit({
      type: "tool.ended",
      run_id: "r",
      call_id: "d1",
      ok: true,
      output: "Tokens are checked in gateway.py:42.\n\n[explore · fast model · 3 tool calls · 18400 tokens]",
      diff: null,
    });
    await frame(setup, "fast · 3 calls · 18K tokens");
  });

  test("/usage breaks the session's tokens down by model and agent", async () => {
    const fake = session();
    const setup = await mount(fake);
    const usage = (input: number, output: number, read = 0, write = 0) => ({ input_tokens: input, output_tokens: output, cache_read_tokens: read, cache_write_tokens: write });
    fake.emit({
      type: "usage.recorded",
      lines: [
        { role: "main", model: "claude-opus-5-5", agent: "", uses: 2, usage: usage(20_000, 8_000, 90_000, 10_000) },
        { role: "fast", model: "claude-haiku-5-5", agent: "explore", uses: 3, usage: usage(40_000, 2_000) },
      ],
    });
    await setup.mockInput.typeText("/usage");
    await setup.mockInput.pressEnter();
    const tray = await frame(setup, "usage · this session");
    expect(tray).toContain("main · claude-opus-5-5");
    expect(tray).toContain("agent explore");
    expect(tray).toContain("in 20K");
    expect(tray).toContain("75% cached");
    expect(tray).toContain("in 160K · out 10K tokens  56% cached · 10K written to the cache");
  });

  test("/context shows what fills the prompt and flags a cache miss", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({
      type: "context.usage",
      context: {
        tokens: 40_000,
        window: 200_000,
        compact_at: 0.9,
        hit: 0.2,
        parts: [
          { kind: "system", name: null, tokens: 2_000 },
          { kind: "tool_results", name: "read", tokens: 30_000 },
          { kind: "messages", name: null, tokens: 8_000 },
        ],
      },
    });
    await setup.mockInput.typeText("/context");
    await setup.mockInput.pressEnter();
    const tray = await frame(setup, "context · the agent's prompt");
    expect(tray).toMatch(/read results\s+30K\s+15%/);
    expect(tray).toContain("40K of 200K");
    expect(tray).toContain("20% cached  most of it was sent at full price");
  });

  test("/agents lists the sub-agents and the host creates one step by step", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({
      type: "agents.changed",
      agents: [{ name: "explore", description: "Broad read-only research.", role: "fast", tools: ["read", "grep"], scope: null, read_only: true, enabled: true }],
    });
    await setup.mockInput.typeText("/agents");
    await setup.mockInput.pressEnter();
    const list = await frame(setup, "agents · 1");
    expect(list).toContain("read-only");
    expect(list).toContain("built in");
    await setup.mockInput.pressArrow("down");
    await setup.mockInput.pressEnter();
    await frame(setup, "create an agent");
    await setup.mockInput.typeText("reviewer");
    await setup.mockInput.pressEnter();
    await frame(setup, "When to use it");
    await setup.mockInput.typeText("Reviews a diff for bugs.");
    await setup.mockInput.pressEnter();
    await frame(setup, "Instructions");
    await setup.mockInput.typeText("Report each bug with path:line.");
    await setup.mockInput.pressEnter();
    await frame(setup, "Read and run commands");
    await setup.mockInput.pressArrow("down");
    await setup.mockInput.pressEnter();
    await frame(setup, "Model");
    await setup.mockInput.pressEnter();
    await frame(setup, "Every project");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([
      {
        type: "agents.create",
        name: "reviewer",
        description: "Reviews a diff for bugs.",
        prompt: "Report each bug with path:line.",
        tools: ["read", "grep", "glob", "ls", "bash"],
        model: "fast",
        scope: "project",
      },
    ]);
  });

  test("typing a prompt and pressing enter sends it", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("hello");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([{ type: "prompt.submit", text: "hello", delivery: "now" }]);
  });

  test("a skill command goes to the host as a prompt", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/skill:grill my plan");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([{ type: "prompt.submit", text: "/skill:grill my plan", delivery: "now" }]);
  });

  test("slash commands become protocol commands and unknown ones are explained", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/mode review");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([{ type: "session.set_prompt_mode", mode: "review" }]);
    await setup.mockInput.typeText("/nope");
    await setup.mockInput.pressEnter();
    await frame(setup, "unknown command /nope");
  });

  test("the host answers an approval from the keyboard", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "participant.joined", participant: ALIA });
    fake.emit({
      type: "approval.requested",
      approval: { id: "ap1", call: CALL, provenance: GUEST, timeout_at: new Date(Date.now() + 60_000).toISOString(), suggested_patterns: ["rm *"], warnings: [], folder: null },
    });
    const text = await frame(setup, "Approve ");
    expect(text).toContain("Approve rm a.txt?");
    expect(text).toContain("Alia");
    expect(text).toContain("NEEDS YOU");
    await tick(500);
    await setup.mockInput.pressKey("n");
    await tick(100);
    expect(fake.commands).toEqual([{ type: "approval.respond", approval_id: "ap1", decision: "reject" }]);
  });

  test("keys pressed right after an approval appears are ignored", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({
      type: "approval.requested",
      approval: { id: "ap1", call: CALL, provenance: GUEST, timeout_at: new Date(Date.now() + 60_000).toISOString(), suggested_patterns: [], warnings: [], folder: null },
    });
    await frame(setup, "Approve ");
    await setup.mockInput.pressKey("y");
    await tick(100);
    expect(fake.commands).toEqual([]);
  });

  test("an approval never steals the keys of a half-typed prompt", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("ye");
    fake.emit({
      type: "approval.requested",
      approval: { id: "ap1", call: CALL, provenance: GUEST, timeout_at: new Date(Date.now() + 60_000).toISOString(), suggested_patterns: [], warnings: [], folder: null },
    });
    await frame(setup, "tab: 1 waiting for you");
    await setup.mockInput.typeText("s");
    await tick(100);
    expect(fake.commands).toEqual([]);
    expect(await frame(setup, "yes")).toContain("❯ yes");
  });

  test("the host approves a proposal after editing it", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "participant.joined", participant: ALIA });
    fake.emit({ type: "proposal.created", proposal: { id: "pr1", author_id: "p_alia", text: "delete everything", delivery: "now", attachments: [], client_request_id: null } });
    await frame(setup, "proposal");
    await setup.mockInput.pressTab();
    await tick(100);
    await frame(setup, "edit first");
    await setup.mockInput.pressKey("e");
    await frame(setup, "editing the proposal");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([
      { type: "proposal.decide", proposal_id: "pr1", decision: "approve", edited_text: "delete everything" },
    ]);
  });

  test("a participant is told the host reviews prompts, a viewer is told how to ask to write", async () => {
    const review = session("participant");
    review.emit({ type: "session.snapshot", state: { ...review.projection.state, prompt_mode: "review" }, streaming: {}, typing: [] });
    const participant = await mount(review);
    expect(await frame(participant, "the host approves it")).toContain("review");

    const viewer = await mount(session("viewer"));
    expect(await frame(viewer, "/access asks the host")).toContain("watching");
  });

  test("the side panel hides with ctrl+b and on narrow terminals", async () => {
    const setup = await mount(session());
    await frame(setup, "PARTICIPANTS");
    await setup.mockInput.pressKey("b", { ctrl: true });
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("PARTICIPANTS");
    await setup.mockInput.pressKey("b", { ctrl: true });
    await frame(setup, "PARTICIPANTS");
    setup.resize(70, 30);
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("PARTICIPANTS");
  });

  test("a streamed markdown reply grows in place", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "message.started", run_id: "r", message_id: "m1" });
    fake.emit({ type: "message.delta", message_id: "m1", text: "# Title\n\nFirst **bold** paragraph.\n\n", thinking: false });
    fake.emit({ type: "message.delta", message_id: "m1", text: "- one\n- two", thinking: false });
    const text = await frame(setup, "two");
    expect(text).toContain("Title");
    expect(text).toContain("First bold paragraph.");
    expect(text.match(/⏺ /g)?.length).toBe(1);
  });

  test("a run shows a working line instead of an empty reply", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "run.started", run_id: "r", prompt_id: "pm0", provenance: GUEST });
    fake.emit({ type: "message.started", run_id: "r", message_id: "m1" });
    const text = await frame(setup, "esc to interrupt");
    expect(text).toContain("esc to interrupt");
    expect(text).not.toContain("⏺");
  });

  test("shift+tab cycles the permission mode and the line under the composer follows it", async () => {
    const fake = session();
    const setup = await mount(fake);
    await frame(setup, "ask before changes");
    await setup.mockInput.pressTab({ shift: true });
    await tick(100);
    expect(fake.commands).toEqual([{ type: "session.set_permission_mode", mode: "accept_edits" }]);
    fake.emit({ type: "session.permission_mode_changed", mode: "plan" });
    await frame(setup, "plan mode on");
  });

  test("after a plan the host starts the work in auto mode", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "session.permission_mode_changed", mode: "plan" });
    fake.emit({ type: "run.started", run_id: "r", prompt_id: "pm0", provenance: GUEST });
    fake.emit({ type: "message.started", run_id: "r", message_id: "m1" });
    fake.emit({ type: "message.ended", run_id: "r", message_id: "m1", text: "1. edit app.py", thinking: "" });
    fake.emit({ type: "run.ended", run_id: "r", reason: "stop", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }, error: null });
    await frame(setup, "plan ready");
    await tick(500);
    await setup.mockInput.pressKey("a");
    await tick(100);
    expect(fake.commands).toEqual([
      { type: "session.set_permission_mode", mode: "auto" },
      { type: "prompt.submit", text: "The host approved the plan. Implement it now.", delivery: "now" },
    ]);
  });

  test("a fenced code block is drawn in a box with its language", async () => {
    const fake = session();
    const setup = await mount(fake);
    const reply = "Fixed:\n\n```python\ndef add(a, b):\n    return a + b\n```\n";
    fake.emit({ type: "message.started", run_id: "r", message_id: "m1" });
    fake.emit({ type: "message.delta", message_id: "m1", text: reply, thinking: false });
    fake.emit({ type: "message.ended", run_id: "r", message_id: "m1", text: reply, thinking: "" });
    const text = await frame(setup, "return a + b");
    expect(text).toContain("python");
    expect(text).toContain("def add(a, b):");
    expect(text).toContain("╭");
  });

  test("the panel lists who is typing and the line above the composer names them", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "participant.joined", participant: ALIA });
    fake.emit({ type: "participant.typing", participant_id: "p_alia", typing: true });
    const text = await frame(setup, "Alia is typing…");
    expect(text).toContain("typing…");
    fake.emit({ type: "participant.typing", participant_id: "p_alia", typing: false });
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("is typing");
  });

  test("my own typing is announced once, refreshed sparingly and ends with the prompt", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("hel");
    await tick(100);
    await setup.mockInput.typeText("lo");
    await tick(100);
    expect(fake.sent).toEqual([{ type: "presence.typing", typing: true }]);
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.sent).toEqual([
      { type: "presence.typing", typing: true },
      { type: "presence.typing", typing: false },
      { type: "prompt.submit", text: "hello", delivery: "now" },
    ]);
  });

  test("typing a slash command is not announced, and viewers never announce", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/mo");
    await tick(100);
    expect(fake.sent).toEqual([]);

    const viewer = session("viewer");
    const watching = await mount(viewer);
    await watching.mockInput.typeText("hi");
    await tick(100);
    expect(viewer.sent).toEqual([]);
  });

  test("a prompt sent during a run is marked as queued until the agent reads it", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "run.started", run_id: "r", prompt_id: "pm0", provenance: GUEST });
    fake.emit({ type: "prompt.accepted", prompt_id: "pm1", author_id: "p_host", text: "did you read other files?", delivery: "now", provenance: GUEST, attachments: [], via: null, display: null, client_request_id: null });
    const text = await frame(setup, "⧗ queued");
    expect(text).toContain("the agent reads it after its current step");
    expect(text).toContain("1 queued");
    fake.emit({ type: "prompt.dequeued", prompt_id: "pm1", reason: "delivered" });
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("⧗ queued");
  });

  test("the queue is listed in the panel and /cancel removes an entry", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "participant.joined", participant: ALIA });
    fake.emit({ type: "run.started", run_id: "r", prompt_id: "pm0", provenance: GUEST });
    fake.emit({ type: "prompt.accepted", prompt_id: "pm1", author_id: "p_alia", text: "then fix the readme", delivery: "now", provenance: GUEST, attachments: [], via: null, display: null, client_request_id: null });
    fake.emit({ type: "prompt.accepted", prompt_id: "pm2", author_id: "p_alia", text: "and add tests", delivery: "follow_up", provenance: GUEST, attachments: [], via: null, display: null, client_request_id: null });
    const text = await frame(setup, "QUEUE");
    expect(text).toContain("1 Alia");
    expect(text).toContain("then fix the readme");
    expect(text).toContain("2 Alia  after");

    await setup.mockInput.typeText("/cancel 2");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.sent.at(-1)).toEqual({ type: "queue.cancel", prompt_id: "pm2" });

    fake.emit({ type: "prompt.dequeued", prompt_id: "pm1", reason: "delivered" });
    fake.emit({ type: "prompt.dequeued", prompt_id: "pm2", reason: "cancelled" });
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("QUEUE");
    expect(setup.captureCharFrame()).toContain("a queued prompt was cancelled");
  });

  test("/cancel explains an empty queue", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.typeText("/cancel 1");
    await setup.mockInput.pressEnter();
    await frame(setup, "the queue is empty");
    expect(fake.sent).toEqual([]);
  });

  test("F2 opens the settings with three tabs and escape closes them", async () => {
    const setup = await mount(session());
    await setup.mockInput.pressKey("F2");
    const text = await frame(setup, "● Model");
    expect(text).toContain("○ Session");
    expect(text).toContain("○ Appearance");
    await setup.mockInput.pressEscape();
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("○ Appearance");
  });

  test("the buttons in the panel and the top bar open the settings with the mouse", async () => {
    const setup = await mount(session());
    const text = await frame(setup, "menu");
    const lines = text.split("\n");
    const row = lines.findIndex((line) => line.includes("menu") && line.indexOf("menu") > 90);
    const column = (lines[row] ?? "").indexOf("menu");
    await setup.mockMouse.click(column + 1, row);
    await frame(setup, "○ Appearance");
    await setup.mockInput.pressEscape();
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("○ Appearance");

    const top = setup.captureCharFrame().split("\n")[0] ?? "";
    await setup.mockMouse.click(top.lastIndexOf("⚙"), 0);
    await frame(setup, "○ Appearance");
  });

  test("tabs switch with tab and with the mouse", async () => {
    const setup = await mount(session());
    await setup.mockInput.pressKey("F2");
    await frame(setup, "● Model");
    await setup.mockInput.pressTab();
    const session_ = await frame(setup, "Host approves");
    expect(session_).toContain("everyone in the room prompts the agent directly");
    await setup.mockInput.pressTab();
    const look = await frame(setup, "Tokyo Night");
    expect(look).toContain("Daylight");
    expect(look).toContain("High contrast");
    const lines = look.split("\n");
    const row = lines.findIndex((line) => line.includes("● Appearance"));
    const column = (lines[row] ?? "").indexOf("○ Model");
    await setup.mockMouse.click(column + 3, row);
    await frame(setup, "● Model");
  });

  test("choosing a theme and toggling the panel is reported so it can be saved", async () => {
    const saved: Settings[] = [];
    const setup = await testRender(
      <App client={session()} room="r_1" version="0.2.0" guestLink={null} onSettings={(value) => saved.push(value)} onQuit={() => undefined} />,
      { width: 120, height: 40 },
    );
    open.push(setup);
    await setup.renderOnce();
    await setup.mockInput.pressKey("F2");
    await frame(setup, "● Model");
    await setup.mockInput.pressTab();
    await setup.mockInput.pressTab();
    await frame(setup, "Plural");
    await setup.mockInput.pressArrow("down");
    await setup.mockInput.pressEnter();
    await tick(100);
    for (let step = 0; step < 4; step += 1) {
      await setup.mockInput.pressArrow("down");
    }
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(saved.map((value) => [value.theme, value.panel])).toEqual([
      ["tokyo", true],
      ["tokyo", false],
    ]);
    await setup.mockInput.pressEscape();
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("PARTICIPANTS");
  });

  test("the host switches the prompt mode from the Session tab, a participant cannot", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.pressKey("F2");
    await frame(setup, "● Model");
    await setup.mockInput.pressTab();
    await frame(setup, "Host approves");
    await setup.mockInput.pressArrow("down");
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([{ type: "session.set_prompt_mode", mode: "review" }]);

    const guest = session("participant");
    const asGuest = await mount(guest);
    await asGuest.mockInput.pressKey("F2");
    await frame(asGuest, "● Model");
    await asGuest.mockInput.pressTab();
    await frame(asGuest, "Host approves");
    await asGuest.mockInput.pressArrow("down");
    await frame(asGuest, "only the host can change this");
    await asGuest.mockInput.pressEnter();
    await tick(100);
    expect(guest.commands).toEqual([]);
  });

  test("keys typed while the settings are open do not reach the prompt", async () => {
    const fake = session();
    const setup = await mount(fake);
    await setup.mockInput.pressKey("F2");
    await frame(setup, "● Model");
    await setup.mockInput.typeText("hello");
    await setup.mockInput.pressEscape();
    await tick(100);
    await setup.mockInput.pressEnter();
    await tick(100);
    expect(fake.commands).toEqual([]);
  });

  test("turning my typing off stops announcing it", async () => {
    const fake = session();
    const setup = await testRender(
      <App
        client={fake}
        room="r_1"
        version="0.2.0"
        guestLink={null}
        settings={{ ...DEFAULT_SETTINGS, announceTyping: false }}
        onQuit={() => undefined}
      />,
      { width: 120, height: 36 },
    );
    open.push(setup);
    await setup.renderOnce();
    await setup.mockInput.typeText("hello");
    await tick(150);
    expect(fake.sent).toEqual([]);
  });

  test("a demo agent is announced and its name shows in the panel", async () => {
    const setup = await mount(session());
    const text = await frame(setup, "demo agent");
    expect(text).toContain("fixed script");
    expect(text).toContain("demo agent (scripted)");
  });

  test("the panel follows a change of the agent instead of keeping the first name", async () => {
    const fake = session();
    fake.emit({ type: "agent.changed", agent: "Claude · haiku", fast: "" });
    const setup = await mount(fake);
    await frame(setup, "Claude · haiku");

    fake.emit({ type: "agent.changed", agent: "Ollama · qwen3", fast: "" });
    const text = await frame(setup, "Ollama · qwen3");
    expect(text).not.toContain("Claude");
  });

  const DIFF = "--- a/calc.py\n+++ b/calc.py\n@@ -1,3 +1,3 @@\n def add(a, b):\n-    return a - b\n+    return a + b\n";

  function runTool(fake: FakeSession, call: ToolCallView, output: string, ok = true, diff: string | null = null): void {
    fake.emit({ type: "tool.started", run_id: "r", call });
    fake.emit({ type: "tool.ended", run_id: "r", call_id: call.id, ok, output, diff });
  }

  test("a finished tool is one line and ctrl+o opens every tool", async () => {
    const fake = session();
    const setup = await mount(fake);
    runTool(fake, { id: "t1", name: "bash", risk: "exec", subject: "pytest -q", args: {} }, "a\nb\nc\n[exit 0]");
    const collapsed = await frame(setup, "pytest -q");
    expect(collapsed).toContain("⏺ Bash(pytest -q) · 3 lines");
    expect(collapsed).not.toContain("$ pytest -q");

    await setup.mockInput.pressKey("o", { ctrl: true });
    const open = await frame(setup, "$ pytest -q");
    expect(open).toContain("⎿ $ pytest -q");
    expect(open).toContain("c");
    await setup.mockInput.pressKey("o", { ctrl: true });
    await tick(100);
    await setup.renderOnce();
    expect(setup.captureCharFrame()).not.toContain("$ pytest -q");
  });

  test("clicking the line of one tool opens only that tool", async () => {
    const fake = session();
    const setup = await mount(fake);
    runTool(fake, { id: "t1", name: "bash", risk: "exec", subject: "echo first", args: {} }, "first\n[exit 0]");
    runTool(fake, { id: "t2", name: "bash", risk: "exec", subject: "echo second", args: {} }, "second\n[exit 0]");
    const text = await frame(setup, "echo second");
    const lines = text.split("\n");
    const row = lines.findIndex((line) => line.includes("echo second"));
    await setup.mockMouse.click((lines[row] ?? "").indexOf("Bash"), row);
    const open = await frame(setup, "$ echo second");
    expect(open).not.toContain("$ echo first");
    expect(open).toContain("⎿ $ echo second");
    expect(open).toContain("⏺ Bash(echo first)");
    expect(open).not.toContain("$ echo first");
  });

  test("a failing command shows how it failed on its one line", async () => {
    const fake = session();
    const setup = await mount(fake);
    runTool(fake, { id: "t1", name: "bash", risk: "exec", subject: "pytest", args: {} }, "FAILED test_x\n[exit 1]", false);
    expect(await frame(setup, "exit 1")).toContain("⏺ Bash(pytest) · exit 1");
  });

  test("a running command shows only its last line until it is opened", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "tool.started", run_id: "r", call: { id: "t1", name: "bash", risk: "exec", subject: "make all", args: {} } });
    fake.emit({ type: "tool.output", call_id: "t1", chunk: "compiling a\ncompiling b\n" });
    const text = await frame(setup, "compiling b");
    expect(text).not.toContain("compiling a");
    await setup.mockInput.pressKey("o", { ctrl: true });
    const open = await frame(setup, "compiling a");
    expect(open).toContain("compiling b");
  });

  test("a finished edit shows its diff without a click and copy waits for the open view", async () => {
    const fake = session();
    const setup = await mount(fake);
    runTool(fake, { id: "t1", name: "edit", risk: "write", subject: "calc.py", args: {} }, "edited", true, DIFF);
    const text = await frame(setup, "return a + b");
    expect(text).toMatch(/2 - {5}return a - b/);
    expect(text).not.toContain("copy");
    await setup.mockInput.pressKey("o", { ctrl: true });
    expect(await frame(setup, "copy")).toContain("return a + b");
  });

  test("a failed command shows the end of its error without opening it", async () => {
    const fake = session();
    const setup = await mount(fake);
    runTool(fake, { id: "t1", name: "bash", risk: "exec", subject: "make", args: {} }, "building\nld: symbol not found\n[exit 2]", false);
    const text = await frame(setup, "ld: symbol not found");
    expect(text).toContain("· exit 2");
  });

  test("a long run of tools folds the early steps and ctrl+o opens them", async () => {
    const fake = session();
    const setup = await mount(fake, 120, 50);
    for (let index = 0; index < 8; index += 1) {
      runTool(fake, { id: `t${index}`, name: "read", risk: "read", subject: `file${index}.py`, args: {} }, "x");
    }
    const text = await frame(setup, "3 earlier steps");
    expect(text).not.toContain("file0.py");
    expect(text).toContain("file7.py");
    expect(text).toContain("8 steps");
    await setup.mockInput.pressKey("o", { ctrl: true });
    expect(await frame(setup, "file0.py")).not.toContain("earlier steps");
  });

  test("while the agent works a verb with a spinner shows, and a finished run says how long it took", async () => {
    const fake = session();
    const setup = await mount(fake);
    fake.emit({ type: "run.started", run_id: "r", prompt_id: "pm0", provenance: GUEST });
    const working = await frame(setup, "esc to interrupt");
    expect(working).toMatch(/[·✢✳✶✻✽] \w+ing…/);
    await tick(2200);
    fake.emit({ type: "run.ended", run_id: "r", reason: "stop", usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_write_tokens: 0 }, error: null });
    expect(await frame(setup, "· done")).toMatch(/✻ \w+ed for \d+s · done/);
  });

  test("an edit says what it added and removed and opens into a numbered diff", async () => {
    const fake = session();
    const setup = await mount(fake);
    runTool(fake, { id: "t1", name: "edit", risk: "write", subject: "calc.py", args: {} }, "edited", true, DIFF);
    expect(await frame(setup, "+1 −1")).toContain("⏺ Edit(calc.py) · +1 −1");
    await setup.mockInput.pressKey("o", { ctrl: true });
    const open = await frame(setup, "return a + b");
    expect(open).toMatch(/1\s+def add\(a, b\):/);
    expect(open).toMatch(/2 - {5}return a - b/);
    expect(open).toMatch(/2 \+ {5}return a \+ b/);
  });

  test("a broken diff does not break the card", async () => {
    const fake = session();
    const setup = await mount(fake);
    runTool(fake, { id: "t1", name: "edit", risk: "write", subject: "calc.py", args: {} }, "edited", true, "@@ -1,9 +1,9 @@\n-a\n+b");
    await setup.mockInput.pressKey("o", { ctrl: true });
    expect(await frame(setup, "Edit(calc.py)")).toContain("+1 −1");
  });
});
