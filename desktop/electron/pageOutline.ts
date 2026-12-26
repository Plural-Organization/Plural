// A page as the agent reads it (ADR 0065): what the browser tells a screen reader, line by line, with a number on
// each thing that can be used. Worked out here from the accessibility tree, apart from the browser that gives it.

/** A node of `Accessibility.getFullAXTree`, as much of it as is read. */
export interface AXNode {
  nodeId: string;
  ignored?: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
  childIds?: string[];
  backendDOMNodeId?: number;
}

export interface Outline {
  text: string;
  /** The page's own ids of the numbered things: the number is the place in the list, from 1. */
  refs: number[];
}

export const OUTLINE_CHARS = 30_000;
const NAME_CHARS = 200;

// What is used by itself, and told by its name: nothing inside it is read again.
const CONTROLS = new Set(["button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "switch", "slider", "spinbutton", "menuitem", "menuitemcheckbox", "menuitemradio", "tab", "treeitem", "option", "DisclosureTriangle", "PopUpButton", "ColorWell", "Date", "DateTime", "InputTime"]);
// These can hold more to press: the choices of a list, a branch of a tree, a menu within a menu, the cross of a tab.
const HOLDERS = new Set(["listbox", "combobox", "treeitem", "menuitem", "tab", "link", "option"]);
const REGIONS = new Set(["dialog", "alertdialog", "navigation", "main", "form", "search", "alert", "status", "tabpanel", "menu"]);
const SILENT = new Set(["InlineTextBox", "MenuListPopup", "LineBreak", "ListMarker"]);

/** One line of the page's own words: no line break, and nothing that hides or turns the text around it. */
export const plain = (value: unknown, limit = NAME_CHARS): string => {
  const text = (typeof value === "string" || typeof value === "number" ? String(value) : "")
    .replace(/[\p{Cf}]/gu, "")
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim();
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
};

export function outline(frames: readonly (readonly AXNode[])[], limit = OUTLINE_CHARS): Outline {
  const lines: string[] = [];
  const refs: number[] = [];
  let words = "";
  const flush = () => {
    const text = plain(words, 2_000);
    words = "";
    // The page's words never look like a numbered line of ours.
    if (text !== "") lines.push(/^\[\d+\]/.test(text) ? `· ${text}` : text);
  };
  for (const nodes of frames) {
    const byId = new Map(nodes.map((node) => [node.nodeId, node]));
    const has = (node: AXNode, name: string): unknown => node.properties?.find((item) => item.name === name)?.value.value;
    const under = (node: AXNode, depth = 0): string => (depth > 40 ? "" : (node.childIds ?? []).map((id) => byId.get(id)).map((child) => (child === undefined ? "" : child.role?.value === "StaticText" ? String(child.name?.value ?? "") : under(child, depth + 1))).join(" "));
    const seen = new Set<string>();
    const walk = (node: AXNode | undefined, depth: number): void => {
      if (node === undefined || seen.has(node.nodeId) || depth > 200) return;
      seen.add(node.nodeId);
      const into = () => (node.childIds ?? []).forEach((id) => walk(byId.get(id), depth + 1));
      const role = String(node.role?.value ?? "");
      if (node.ignored === true) return into();
      if (SILENT.has(role)) return;
      if (role === "StaticText") {
        words += `${String(node.name?.value ?? "")} `;
        return;
      }
      const name = plain(node.name?.value);
      const usable = CONTROLS.has(role) || (has(node, "focusable") === true && role !== "RootWebArea" && role !== "Iframe" && role !== "dialog");
      if (usable && node.backendDOMNodeId !== undefined) {
        flush();
        refs.push(node.backendDOMNodeId);
        const inside = name !== "" || CONTROLS.has(role) ? "" : under(node);
        // What is pressed as one thing is told by its words; a big one that only scrolls is read as the page is.
        const whole = inside.length <= NAME_CHARS;
        const shown = name !== "" ? name : role === "listbox" ? "" : CONTROLS.has(role) ? plain(under(node)) : whole ? plain(inside) : "";
        const value = plain(node.value?.value);
        const states = [
          has(node, "disabled") === true ? "disabled" : "",
          has(node, "checked") === "true" || has(node, "checked") === true ? "checked" : "",
          has(node, "selected") === true ? "selected" : "",
          has(node, "expanded") === true ? "open" : has(node, "expanded") === false ? "closed" : "",
          has(node, "focused") === true ? "focused" : "",
          has(node, "invalid") === "true" || has(node, "invalid") === true ? "invalid" : "",
          has(node, "required") === true ? "required" : "",
        ].filter(Boolean);
        const kind = role === "generic" ? "element" : role;
        lines.push(`[${refs.length}] ${kind}${shown === "" ? "" : ` "${shown}"`}${value === "" ? "" : ` = "${value}"`}${states.length === 0 ? "" : ` (${states.join(", ")})`}`);
        // The browser's own list says what there is, for `choose`. One made by the page is pressed choice by choice.
        const popup = role === "combobox" ? (node.childIds ?? []).map((id) => byId.get(id)).find((child) => child?.role?.value === "MenuListPopup") : undefined;
        if (popup !== undefined) {
          const options: string[] = [];
          const collect = (at: AXNode) => (at.childIds ?? []).forEach((id) => {
            const child = byId.get(id);
            if (child === undefined) return;
            if (child.role?.value === "option") options.push(plain(child.name?.value, 80));
            else collect(child);
          });
          collect(popup);
          if (options.length > 0) lines.push(`    options: ${options.slice(0, 50).join(" | ")}${options.length > 50 ? " | …" : ""}`);
        } else if (HOLDERS.has(role)) {
          (node.childIds ?? []).forEach((id) => walkControls(byId.get(id), depth + 1));
        } else if (!CONTROLS.has(role)) {
          if (name === "" && whole) (node.childIds ?? []).forEach((id) => walkControls(byId.get(id), depth + 1));
          else into();
        }
        return;
      }
      if (role === "heading") {
        flush();
        lines.push(`${"#".repeat(Math.min(6, Math.max(1, Number(has(node, "level")) || 1)))} ${name !== "" ? name : plain(under(node))}`);
        // A link in a heading is still one to press.
        (node.childIds ?? []).forEach((id) => walkControls(byId.get(id), depth + 1));
        return;
      }
      if (role === "image" || role === "img") {
        flush();
        if (name !== "") lines.push(`image "${name}"`);
        return;
      }
      if (role === "Iframe") {
        flush();
        lines.push(`frame${name === "" ? "" : ` "${name}"`}`);
        return;
      }
      if (REGIONS.has(role)) {
        flush();
        lines.push(`-- ${role}${name === "" ? "" : ` "${name}"`}`);
        into();
        flush();
        return;
      }
      if (role === "cell" || role === "gridcell" || role === "columnheader" || role === "rowheader") {
        into();
        words += "| ";
        return;
      }
      flush();
      into();
      flush();
    };
    const walkControls = (node: AXNode | undefined, depth: number): void => {
      if (node === undefined || depth > 200) return;
      if (node.ignored !== true && CONTROLS.has(String(node.role?.value ?? ""))) walk(node, depth);
      else (node.childIds ?? []).forEach((id) => walkControls(byId.get(id), depth + 1));
    };
    walk(nodes[0], 0);
    flush();
  }
  let text = lines.join("\n");
  if (text.length > limit) text = `${text.slice(0, text.lastIndexOf("\n", limit))}\n(The page goes on; only its start is here.)`;
  return { text, refs };
}
