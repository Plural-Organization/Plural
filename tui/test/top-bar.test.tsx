import { afterEach, expect, test } from "bun:test";
import { testRender } from "@opentui/react/test-utils";
import type { SessionState } from "@plural/client";
import { TopBar } from "../src/components/TopBar";

type Setup = Awaited<ReturnType<typeof testRender>>;
const open: Setup[] = [];
afterEach(() => {
  while (open.length) open.pop()?.renderer.destroy();
});

test("the bar shows the session's modes", async () => {
  const state = { prompt_mode: "open", chat_mode: "mention" } as SessionState;
  const setup = await testRender(<TopBar state={state} update={null} onSettings={() => {}} />, { width: 100, height: 3 });
  open.push(setup);
  await setup.renderOnce();
  const frame = setup.captureCharFrame();
  expect(frame).toContain("Plural");
  expect(frame).toContain("prompts open");
});
