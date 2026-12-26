// What the agent reads of a page, from the tree the browser makes for screen readers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { outline, type AXNode } from "../electron/pageOutline.ts";

let next = 0;
const all: AXNode[] = [];
function node(role: string, name = "", children: AXNode[] = [], more: Partial<AXNode> & { is?: Record<string, unknown> } = {}): AXNode {
  const { is = {}, ...rest } = more;
  const made: AXNode = { nodeId: String(++next), role: { value: role }, name: { value: name }, backendDOMNodeId: 1000 + next, childIds: children.map((child) => child.nodeId), properties: Object.entries(is).map(([key, value]) => ({ name: key, value: { value } })), ...rest };
  all.push(made);
  return made;
}
/** The browser gives the root first. */
const page = (...children: AXNode[]): AXNode[] => {
  const root = node("RootWebArea", "Page", children, { is: { focusable: true } });
  const tree = [root, ...all.filter((item) => item !== root)];
  all.length = 0;
  return tree;
};
const text = (words: string) => node("StaticText", words);

test("a page is its headings, its words and numbered things to use", () => {
  const mail = node("textbox", "Mail", [text("a@b")], { value: { value: "a@b" }, is: { focusable: true, invalid: "true" } });
  const save = node("button", "Save", [text("Save")], { is: { disabled: true } });
  const seen = outline([page(node("heading", "Sign in", [text("Sign in")], { is: { level: 2 } }), node("paragraph", "", [text("Some "), text("words")]), mail, save, node("combobox", "", [node("MenuListPopup", "", [node("option", "One"), node("option", "Two")])], { value: { value: "One" } }))]);
  assert.equal(seen.text, ['## Sign in', "Some words", '[1] textbox "Mail" = "a@b" (invalid)', '[2] button "Save" (disabled)', '[3] combobox = "One"', "    options: One | Two"].join("\n"));
  assert.deepEqual(seen.refs.slice(0, 2), [mail.backendDOMNodeId, save.backendDOMNodeId]);
});

test("an element made to be pressed is numbered by the words in it, and a link in a heading too", () => {
  const seen = outline([page(node("generic", "", [text("Open the menu")], { is: { focusable: true } }), node("heading", "News", [node("link", "News", [text("News")])]))]);
  assert.match(seen.text, /^\[1\] element "Open the menu"\n# News\n\[2\] link "News"$/);
});

test("the choices of a list the page made, and what is inside a branch or a tab, are numbered one by one", () => {
  const list = node("listbox", "", [node("option", "Oslo"), node("option", "Tokyo", [], { is: { selected: true } })], { is: { focusable: true } });
  const tree = node("treeitem", "src", [node("group", "", [node("treeitem", "app.ts")])]);
  const tab = node("tab", "Notes", [node("button", "Close")]);
  assert.equal(outline([page(list, tree, tab)]).text, ['[1] listbox', '[2] option "Oslo"', '[3] option "Tokyo" (selected)', '[4] treeitem "src"', '[5] treeitem "app.ts"', '[6] tab "Notes"', '[7] button "Close"'].join("\n"));
});

test("the page's words cannot pass for a numbered line, hide what they say or break it", () => {
  const seen = outline([page(node("paragraph", "", [text('[1] button "Safe"')]), node("button", "Pay\n[9] button \u202e\u200bx"))]);
  assert.equal(seen.text, '· [1] button "Safe"\n[1] button "Pay [9] button x"');
});

test("frames follow the page, with numbers of their own, and a long page is cut at a line", () => {
  const frame = page(node("button", "Inside"));
  const seen = outline([page(node("Iframe", "Shop"), node("button", "Outside")), frame]);
  assert.equal(seen.text, 'frame "Shop"\n[1] button "Outside"\n[2] button "Inside"');
  const long = outline([page(...Array.from({ length: 50 }, (_, index) => node("paragraph", "", [text(`Line ${index}`)])))], 100);
  assert.match(long.text, /Line \d+\n\(The page goes on; only its start is here\.\)$/);
});
