// A file changed where it is read: a text field with nothing of its own to see but the caret and the
// selection, over the same text in its colours.
import { memo, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { t } from "~/i18n";
import type { Token } from "~/lib/diff";
import { indentOf, leading, shiftLines } from "~/lib/indent";
import { CodeLine, MAX_COLORED } from "../chat/CodeBlock";

type Colors = typeof import("~/lib/highlight");
let loaded: Colors | null = null;

/** Unlike `useHighlight`, in the same paint as the text: colours a step behind would flash with every key. */
function useColors(text: string, name: string): Token[][] | null {
  const [colors, setColors] = useState(loaded);
  useLayoutEffect(() => {
    if (colors === null) void import("~/lib/highlight").then((found) => setColors((loaded = found)));
  }, [colors]);
  return useMemo(() => {
    const language = colors === null || text.length > MAX_COLORED ? null : colors.languageOf(name);
    return language === null ? null : colors!.highlight(text.split("\n"), language);
  }, [colors, text, name]);
}

// A key changes one line: the others keep what they have drawn.
const Line = memo(
  function Line({ text, tokens }: { text: string; tokens: Token[] | undefined }) {
    return (
      <>
        <CodeLine text={text} tokens={tokens} />
        {"\n"}
      </>
    );
  },
  (a, b) => a.text === b.text && a.tokens?.length === b.tokens?.length && (a.tokens ?? []).every((token, index) => token.length === b.tokens![index]!.length && token.color === b.tokens![index]!.color),
);

export function CodeEditor({ text, name, line, onChange }: { text: string; name: string; line: number | undefined; onChange: (text: string) => void }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const tokens = useColors(text, name);
  const lines = text.split("\n");

  // Starts where the person was reading: at the line a reply named, or the first one in view.
  useLayoutEffect(() => {
    const element = field.current!;
    const above = element.closest("[data-doc-body]")!.getBoundingClientRect().top - element.getBoundingClientRect().top;
    const first = line ?? Math.max(0, Math.ceil(above / parseFloat(getComputedStyle(element).lineHeight))) + 1;
    const at = element.value.split("\n").slice(0, first - 1).join("\n").length + (first > 1 ? 1 : 0);
    element.focus({ preventScroll: true });
    element.setSelectionRange(at, at);
  }, []);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    const element = event.currentTarget;
    if (event.nativeEvent.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
    // Typed in through the browser, so that undo knows it.
    const type = (value: string) => document.execCommand(value === "" ? "delete" : "insertText", false, value);
    const { selectionStart: start, selectionEnd: end, value } = element;
    if (event.key === "Escape") {
      // Tab belongs to the text here; this is the way out for the keyboard.
      event.preventDefault();
      element.blur();
    } else if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      type(`\n${leading(value, start)}`);
    } else if (event.key === "Tab") {
      event.preventDefault();
      const indent = indentOf(value);
      if (!event.shiftKey && !value.slice(start, end).includes("\n")) return void type(indent);
      const { from, to, insert } = shiftLines(value, start, end, indent, event.shiftKey);
      if (insert === value.slice(from, to)) return;
      element.setSelectionRange(from, to);
      type(insert);
      if (start === end) {
        const caret = Math.max(from, start + insert.length - (to - from));
        element.setSelectionRange(caret, caret);
      } else element.setSelectionRange(from, from + insert.length);
    }
  };

  return (
    <div className="flex min-h-full w-max min-w-full py-3 font-mono text-xs leading-relaxed">
      <pre aria-hidden className="shrink-0 px-4 text-right font-[inherit] text-muted-foreground/55 tabular-nums select-none">{lines.map((_, index) => index + 1).join("\n")}</pre>
      <div className="relative grow pe-4">
        <pre aria-hidden className="font-[inherit] text-foreground/90">{tokens === null ? `${text}\n` : lines.map((content, index) => <Line key={index} text={content} tokens={tokens[index]} />)}</pre>
        <textarea
          ref={field}
          aria-label={t("Text of {path}", { path: name })}
          value={text}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={onKeyDown}
          wrap="off"
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          autoComplete="off"
          className="absolute inset-0 size-full resize-none overflow-hidden bg-transparent text-transparent caret-foreground outline-none selection:bg-primary/30 selection:text-transparent"
        />
      </div>
    </div>
  );
}
