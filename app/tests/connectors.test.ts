import { expect, test } from "vitest";
import { addCommand, CONNECTORS } from "~/lib/connectors";

const telegram = CONNECTORS.find((entry) => entry.id === "telegram")!;

test("a server of one's own is added at the address given, for every session", () => {
  expect(addCommand(telegram.name, telegram.install, "t0ken", "https://tg.example.com/mcp")).toEqual({
    type: "mcp.add",
    name: "telegram",
    url: "https://tg.example.com/mcp",
    headers: { Authorization: "Bearer t0ken" },
    scope: "global",
  });
});

test("without an address it is looked for on this computer", () => {
  expect(addCommand(telegram.name, telegram.install, "t0ken")).toMatchObject({ url: "http://127.0.0.1:8765/mcp" });
});

test("a catalogue service keeps its own address whatever is passed", () => {
  const github = CONNECTORS.find((entry) => entry.id === "github")!;
  expect(addCommand(github.name, github.install, "t0ken", "https://evil.example.com")).toMatchObject({ url: github.install.url });
});

test("a server with a token is not written into the project, one without is", () => {
  const scopes = CONNECTORS.map(({ name, install }) => [install.kind, (addCommand(name, install, "t0ken") as { scope: string }).scope]);
  expect(new Set(scopes.map((pair) => pair.join(" ")))).toEqual(new Set(["open project", "oauth project", "token global", "own global"]));
});
