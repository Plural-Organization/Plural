// What the first-run page tells a person, or their agent, to run.
import { expect, test } from "vitest";
import { agentPrompt, daemonPrompt, DAEMON_PORT, INSTALL, INSTALL_URL, linkCommand, manualSteps } from "../src/lib/install.ts";

test("the link command carries the code, and so does the prompt for an agent", () => {
  expect(linkCommand("abc-123")).toBe("plural login --code abc-123");
  expect(agentPrompt("abc-123")).toContain("plural login --code abc-123");
});

test("both prompts install from the project's own script, without sudo, and name no other command", () => {
  for (const prompt of [agentPrompt("x"), daemonPrompt()]) {
    expect(prompt).toContain(`curl -fsSL ${INSTALL_URL} -o /tmp/plural-install.sh`);
    expect(prompt).toContain("do not use sudo");
    expect(prompt).toContain("PLURAL_OK");
    expect([...prompt.matchAll(/https?:\/\/[^\s)"']+/g)].map((match) => match[0]).filter((url) => url !== INSTALL_URL && !url.startsWith("http://127.0.0.1"))).toEqual([]);
  }
});

test("the daemon prompt asks the person only for what they alone can do, and checks the daemon on this computer", () => {
  const prompt = daemonPrompt();
  expect(prompt).toContain(`http://127.0.0.1:${DAEMON_PORT}/v1/status`);
  expect(prompt.match(/\(needs me\)/g)).toHaveLength(2);
});

test("the manual steps are one command each", () => {
  expect(manualSteps().map((step) => step.command)).toEqual([INSTALL, "plural login"]);
});
