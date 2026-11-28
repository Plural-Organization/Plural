import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { TeammateLine } from "./TeammateLine";

const call = { id: "c1", name: "teammate", risk: "exec", subject: "Aigerim: Read README", args: { person: "Aigerim", task: "Read README.md and report" } } as never;

test("a teammate's report reads as their agent answering", () => {
  const html = renderToStaticMarkup(
    <TeammateLine item={{ kind: "tool", id: "c1", call, status: "ok", output: "The script is scripts/deploy.sh.\n\n[Aigerim · Claude Code]", diff: null, live: "" }} />,
  );
  for (const text of ["Aigerim&#x27;s Claude Code", "reported back", "Read README.md and report", "scripts/deploy.sh"]) expect(html).toContain(text);
  expect(html).not.toContain("[Aigerim · Claude Code]");
});

test("while it works, the last steps show", () => {
  const html = renderToStaticMarkup(
    <TeammateLine item={{ kind: "tool", id: "c1", call, status: "running", output: "", diff: null, live: "Aigerim's Claude Code\nAigerim took it\n· read README.md\n" }} />,
  );
  expect(html).toContain("working on their computer");
  expect(html).toContain("read README.md");
});
