import { expect, test } from "bun:test";
import { Projection, type Participant } from "@plural/client";
import { whoRows } from "../src/trays";

const person = (id: string, name: string, change: Partial<Participant> = {}): Participant => ({ id, name, role: "participant", connected: true, sealed: true, ...change });
const HOST = { key: "k".repeat(43), code: "12345 67890 12345 67890" };

function who(people: Participant[], host: typeof HOST | null): string {
  const projection = new Projection();
  projection.state = { ...projection.state, participants: Object.fromEntries(people.map((item) => [item.id, item])) };
  return whoRows(projection, host).map((row) => row.map((bit) => (typeof bit === "string" ? bit : "text" in bit ? bit.text : "")).join("")).join("\n");
}

test("/who says that the relay cannot read a sealed session, and gives the code to compare", () => {
  const text = who([person("a", "Alia"), person("c", "Cleo", { connected: false, sealed: false })], HOST);
  expect(text).toContain("the relay cannot read this session");
  expect(text).toContain(HOST.code);
  expect(text).not.toContain("not encrypted");
});

test("/who names whoever opens the session to the relay", () => {
  const text = who([person("a", "Alia"), person("c", "Cleo", { sealed: false })], HOST);
  expect(text).toContain("the relay can read this session");
  expect(text).toMatch(/Cleo.*not encrypted/);
  expect(text).not.toMatch(/Alia.*not encrypted/);
  expect(who([person("a", "Alia", { sealed: false })], null)).toContain("without the host's key");
});
