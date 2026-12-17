// A chat message shows what people mean by `code`, **bold**, a link and a fenced block.
import { expect, test } from "vitest";
import { chatParts } from "../src/lib/chatText";

test("plain text is one part, as written", () => {
  expect(chatParts("Видела. Это оно?")).toEqual([{ kind: "text", text: "Видела. Это оно?" }]);
});

test("code, bold, italic and strike are told apart", () => {
  expect(chatParts("Поправлю в `auth/session.py` и **добавлю** _тест_, ~~потом~~ сейчас")).toEqual([
    { kind: "text", text: "Поправлю в " },
    { kind: "code", text: "auth/session.py" },
    { kind: "text", text: " и " },
    { kind: "bold", text: "добавлю" },
    { kind: "text", text: " " },
    { kind: "italic", text: "тест" },
    { kind: "text", text: ", " },
    { kind: "strike", text: "потом" },
    { kind: "text", text: " сейчас" },
  ]);
});

test("what is inside code is never read as anything else", () => {
  expect(chatParts("`**not bold** https://x.test`")).toEqual([{ kind: "code", text: "**not bold** https://x.test" }]);
  expect(chatParts("```py\nprint('**hi**')\n```")).toEqual([{ kind: "block", lang: "py", text: "print('**hi**')" }]);
});

test("a fenced block sits between the text around it", () => {
  expect(chatParts("Смотри:\n```\nline 1\nline 2\n```\nвот")).toEqual([
    { kind: "text", text: "Смотри:\n" },
    { kind: "block", lang: "", text: "line 1\nline 2" },
    { kind: "text", text: "\nвот" },
  ]);
});

test("an address is a link, without the full stop or bracket that follows it", () => {
  expect(chatParts("см. https://example.com/docs.")).toEqual([
    { kind: "text", text: "см. " },
    { kind: "link", text: "https://example.com/docs", href: "https://example.com/docs" },
    { kind: "text", text: "." },
  ]);
  expect(chatParts("(https://example.com/a)")[1]).toEqual({ kind: "link", text: "https://example.com/a", href: "https://example.com/a" });
  expect(chatParts("https://en.wikipedia.org/wiki/Plural_(disambiguation)")[0]).toMatchObject({ href: "https://en.wikipedia.org/wiki/Plural_(disambiguation)" });
});

test("sums, paths and names with underscores stay as written", () => {
  for (const text of ["2 * 3 * 4 = 24", "see a_b_c and x_y", "snake_case_name", "5*3 and 4*2"]) {
    expect(chatParts(text)).toEqual([{ kind: "text", text }]);
  }
});

test("only http and https addresses are links", () => {
  expect(chatParts("javascript:alert(1) file:///etc/passwd")).toEqual([{ kind: "text", text: "javascript:alert(1) file:///etc/passwd" }]);
});

test("code fenced on one line keeps its first word", () => {
  expect(chatParts("```npm install```")).toEqual([{ kind: "block", lang: "", text: "npm install" }]);
  expect(chatParts("```hello```")).toEqual([{ kind: "block", lang: "", text: "hello" }]);
});

test("marks inside words of any script and around spaces stay as written", () => {
  for (const text of ["привет_мир_да", "数据_表_名", "f(**a, **b)", "~~/x and ~~/y"]) {
    expect(chatParts(text)).toEqual([{ kind: "text", text }]);
  }
});
