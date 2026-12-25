// The prompt box: T3 Code's composer surface (https://github.com/pingdotgg/t3code, MIT License)
// around Plural's input, with / commands and @ mentions from @plural/client.
import { sendsOnEnter, usePreferences } from "~/state/preferences";
import { historyView, jump, MAX_PROMPT_CHARS, mentionCompletions, mentionNote, NOT_BROWSING, remember, withQuote, type ChannelFile, type Mentionable, type ProposalView, type Role, type Step } from "@plural/client";
import { ArrowUpIcon, FileTextIcon, MicIcon, PaperclipIcon, QuoteIcon, SquareIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from "react";
import { lang, t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { fileCompletions } from "~/lib/files";
import type { Attachments } from "~/session/useAttachments";
import { useVoice } from "~/session/useVoice";
import { suggestions, type CommandHint } from "~/lib/commands";
import { onScreen } from "~/lib/onScreen";
import { loadHistory, recall, saveHistory } from "~/lib/promptHistory";
import { keysText } from "~/lib/shortcuts";
import { cn, isMacPlatform } from "~/lib/utils";
import { useShortcutKeys, useShortcuts } from "~/state/shortcuts";
import { Button } from "../ui/button";
import { useDraft, type Quote } from "~/session/drafts";
import { Tip } from "../ui/tip";
import { AttachmentTray } from "./AttachmentTray";
import { ComposerSurface } from "./ComposerSurface";
import { HistoryList } from "./HistoryList";
import { VoiceStrip } from "./VoiceStrip";

const MAX_HEIGHT = 240;

/** Pasted text this long goes beside the box as a card, as Claude does, rather than flooding it. */
export function pastesAsCard(text: string): boolean {
  return text.length > 1500 || text.split("\n").length > 15;
}
/** The most suggestions the menu lists at once. */
const MAX_HINTS = 12;

interface Hint {
  key: string;
  usage: string;
  description: string;
  insert: string;
}

interface ComposerProps {
  /** Where the box belongs (a session, a channel): its unsent text is kept under this, so a box built again finds it. */
  draftKey?: string;
  role: Role | undefined;
  people: Mentionable[];
  commands: CommandHint[];
  placeholder: string;
  disabled: string | null;
  running: boolean;
  canStop: boolean;
  /** Shown attached above the box, like T3 Code's approval and status banners. */
  banner?: ReactNode;
  footer?: ReactNode;
  /** Files of the channel this is shown in: "@" offers them after the people. */
  files?: readonly ChannelFile[] | undefined;
  /** Files riding with the next prompt; without it the box takes text only. */
  attachments?: Attachments;
  onOpenSettings?: () => void;
  /** True when the text was taken and the box can be emptied; a refused message stays for the person to fix. */
  onSubmit: (text: string) => boolean;
  /** A proposed prompt being reworded: it takes the box over, and the draft comes back afterwards. */
  editing?: ProposalView | null;
  onCancelEdit?: () => void;
  /** Something waits for an answer: Escape then leaves the box, so the answer keys work. */
  waiting?: boolean;
  onStop: () => void;
  onTyping: (text: string) => void;
  /** A new key adds its text to the draft as a quote. */
  quote?: { text: string; key: number } | null;
  /** A new key answers a colleague: their tag goes in the box and their message rides along as a quote. */
  reply?: { name: string; text: string; key: number } | null;
  /** A new key puts its text back in the box (a queued message taken back to edit), before what is typed. */
  restore?: { text: string; key: number } | null;
}

/** Whether Enter takes the marked suggestion instead of sending. A command that has its words already is sent as it stands. */
export const enterPicks = (value: string, command: boolean): boolean => !command || !value.includes(" ");

export function Composer({ draftKey, role, people, commands, placeholder, disabled, running, canStop, banner, footer, files, attachments, onOpenSettings, onSubmit, editing = null, onCancelEdit, waiting = false, onStop, onTyping, quote = null, reply = null, restore = null }: ComposerProps) {
  // What is typed stays with the room, not with this box: it is built again when the screen around it changes.
  const { value, setValue, quotes, setQuotes, pastes, setPastes } = useDraft(draftKey, editing !== null);
  const picker = useRef<HTMLInputElement>(null);
  // Spoken words land where the cursor was, for a read before sending.
  const voice = useVoice((spoken) => {
    const element = area.current;
    setValue((current) => {
      const at = element !== null && document.activeElement === element ? element.selectionStart : current.length;
      const before = current.slice(0, at);
      const after = current.slice(at);
      const glue = before === "" || /\s$/.test(before) ? "" : " ";
      return `${before}${glue}${spoken}${after === "" || /^\s/.test(after) ? "" : " "}${after}`;
    });
    requestAnimationFrame(() => element?.focus());
  });
  const listening = voice.phase === "starting" || voice.phase === "recording" || voice.phase === "transcribing";
  const [pick, setPick] = useState(0);
  // Escape hides the menu for the text as it stands; typing brings it back.
  const [dismissed, setDismissed] = useState<string | null>(null);
  const area = useRef<HTMLTextAreaElement>(null);
  const menuId = useId();
  const commandHints = suggestions(value, role, commands);
  const mentions = commandHints.length === 0 ? mentionCompletions(value, people) : [];
  const named = commandHints.length === 0 && files !== undefined ? fileCompletions(value, files.map((item) => ({ id: item.id, name: item.file.name }))) : [];
  const hints: Hint[] = [
    ...commandHints.map((hint) => ({ key: hint.name, usage: hint.usage, description: heard(hint.description), insert: hint.insert ?? `/${hint.name}${hint.usage.includes(" ") ? " " : ""}` })),
    ...mentions.map(({ person, insert }) => ({ key: person.id, usage: `@${person.label}`, description: mentionNote(person), insert })),
    ...named.map(({ id, name, insert }) => ({ key: id, usage: name, description: t("A file of the channel"), insert })),
  ].slice(0, MAX_HINTS);
  const menuOpen = hints.length > 0 && value !== hints[pick]?.insert && dismissed !== value;
  const optionId = (index: number) => `${menuId}-option-${index}`;
  // The earlier messages the arrows are walking through; the walk shows while the box holds the picked one.
  const [walk, setWalk] = useState({ entries: [] as string[], browsing: NOT_BROWSING });
  const walking = walk.entries[walk.browsing.position] === value;
  const past = walking && !menuOpen ? historyView(walk.entries, walk.browsing) : null;

  useEffect(() => {
    const element = area.current;
    if (element === null) return;
    // Measured with its box held: collapsing it for a moment would make the feed beside it taller
    // for that moment, and the feed's scroll would be cut back, away from its end.
    const box = element.parentElement;
    if (box !== null) box.style.height = `${box.offsetHeight}px`;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`;
    if (box !== null) box.style.height = "";
    // A scrollbar only once the text outgrows the box, not for a line or two.
    element.style.overflowY = element.scrollHeight > MAX_HEIGHT ? "auto" : "hidden";
  }, [value]);

  // A placeholder never wraps: when the whole hint does not fit on one line, its first part does.
  const [fits, setFits] = useState(true);
  useEffect(() => {
    const element = area.current;
    if (element === null) return;
    const measure = document.createElement("canvas").getContext("2d");
    const check = () => {
      if (measure === null) return;
      const style = getComputedStyle(element);
      measure.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
      const room = element.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      setFits(measure.measureText(disabled ?? placeholder).width <= room);
    };
    check();
    const observer = new ResizeObserver(check);
    observer.observe(element);
    return () => observer.disconnect();
  }, [placeholder, disabled]);
  const shownPlaceholder = fits ? (disabled ?? placeholder) : (disabled ?? placeholder).split(" · ")[0]!;

  useEffect(() => {
    if (quote === null || disabled !== null) return;
    setQuotes((now) => (now.some((item) => item.text === quote.text) ? now : [...now, quote]));
    // After the mouse is released, so the click that quoted does not take the focus back.
    const timer = setTimeout(() => {
      const element = area.current;
      if (element) {
        element.focus();
        element.setSelectionRange(element.value.length, element.value.length);
        element.scrollTop = element.scrollHeight;
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [quote?.key]);

  useEffect(() => {
    if (reply === null || disabled !== null) return;
    const tag = `@${reply.name}`;
    // The quote goes first when sent, so the message stays in the room rather than going to them privately.
    setValue((now) => (now.includes(tag) ? now : `${tag} ${now.trimStart()}`));
    const said = reply.text.trim();
    const text = said.length > 300 ? `${said.slice(0, 300)}…` : said;
    if (text !== "") setQuotes((now) => (now.some((item) => item.text === text) ? now : [...now, { key: -reply.key, text }]));
    const timer = setTimeout(() => {
      const element = area.current;
      if (element) {
        element.focus();
        element.setSelectionRange(element.value.length, element.value.length);
      }
    }, 120);
    return () => clearTimeout(timer);
  }, [reply?.key]);

  useEffect(() => {
    if (restore === null) return;
    setValue((now) => (now.trim() === "" ? restore.text : `${restore.text}\n\n${now}`));
    const timer = setTimeout(() => {
      const element = area.current;
      if (element) {
        element.focus();
        element.setSelectionRange(restore.text.length, restore.text.length);
      }
    }, 0);
    return () => clearTimeout(timer);
  }, [restore?.key]);

  useEffect(() => {
    if (editing === null) return;
    const draft = value;
    setValue(editing.text);
    area.current?.focus();
    return () => setValue(draft);
  }, [editing?.id]);

  useEffect(() => setPick(0), [hints.length]);
  // Arrow keys can walk past the menu's visible rows; keep the picked one on screen.
  useEffect(() => {
    if (menuOpen) document.getElementById(optionId(pick))?.scrollIntoView({ block: "nearest" });
  }, [pick, menuOpen]);

  const choose = (hint: Hint) => {
    setValue(hint.insert);
    area.current?.focus();
  };

  const show = (entries: string[], step: Step) => {
    if (step.value === null) return;
    const text = step.value;
    setWalk({ entries, browsing: step.browsing });
    setValue(text);
    // A recalled "/command" must not open the menu: it would take the arrows.
    setDismissed(text);
    onTyping(text);
    requestAnimationFrame(() => area.current?.setSelectionRange(text.length, text.length));
  };

  const filesBusy = attachments?.busy ?? false;
  // What was pasted aside goes after what is typed, so a short ask reads first.
  const typed = [value.trim(), ...pastes.map((item) => item.text.replace(/\s+$/, ""))].filter((part) => part !== "").join("\n\n");
  const text = (quotes.reduce((draft, item) => withQuote(draft, item.text), "") + typed).trim();
  // The host refuses a longer prompt; it is stopped here, before the words could be lost.
  const tooLong = text.length > MAX_PROMPT_CHARS;
  const canSend = (value.trim() !== "" || quotes.length > 0 || pastes.length > 0 || (attachments?.ready ?? 0) > 0) && disabled === null && !filesBusy && !listening && !tooLong;
  // Pasted text past what a prompt holds goes to the agent as a file instead, as Claude does.
  const pastesToFile = () => {
    if (attachments === undefined || pastes.length === 0) return;
    attachments.add([new File([pastes.map((item) => item.text).join("\n\n")], "pasted-text.txt", { type: "text/plain" })]);
    setPastes([]);
  };
  const submit = () => {
    if ((text === "" && (attachments?.ready ?? 0) === 0) || disabled !== null || filesBusy || listening || tooLong) return;
    if (!onSubmit(text)) return;
    setQuotes([]);
    setPastes([]);
    // Read again: another session may have sent something since this box was drawn.
    if (editing === null) saveHistory(remember(loadHistory(), text));
    setWalk({ entries: [], browsing: NOT_BROWSING });
    setValue("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Backspace" && value === "" && quotes.length > 0) {
      event.preventDefault();
      setQuotes((now) => now.slice(0, -1));
      return;
    }
    if (menuOpen) {
      if (event.key === "Escape") {
        event.preventDefault();
        setDismissed(value);
        return;
      }
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        setPick((current) => (current + (event.key === "ArrowDown" ? 1 : hints.length - 1)) % hints.length);
        return;
      }
      if (!event.nativeEvent.isComposing && (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey && hints[pick] && enterPicks(value, commandHints.length > 0)))) {
        event.preventDefault();
        choose(hints[pick]!);
        return;
      }
    }
    if (!event.shiftKey && !event.altKey && !event.metaKey && !event.ctrlKey && !event.nativeEvent.isComposing && !listening && editing === null && ["ArrowUp", "ArrowDown", "Escape"].includes(event.key)) {
      const entries = walking ? walk.entries : loadHistory();
      const step = recall(entries, walk.browsing, event.key, value, event.currentTarget.selectionStart, event.currentTarget.selectionEnd);
      if (step !== null) {
        event.preventDefault();
        show(entries, step);
        return;
      }
    }
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      const withMod = event.metaKey || event.ctrlKey;
      if (sendsOnEnter() || withMod) {
        event.preventDefault();
        submit();
        return;
      }
    }
    if (event.key === "Escape" && listening) {
      event.preventDefault();
      voice.cancel();
      return;
    }
    if (event.key === "Escape" && editing !== null) {
      event.preventDefault();
      onCancelEdit?.();
      return;
    }
    if (event.key === "Escape" && value === "") {
      event.preventDefault();
      if (running && canStop && !waiting) onStop();
      else event.currentTarget.blur();
    }
  };

  // Holding Option alone talks while it is held, when the person
  // turned that on, and only from this box: Option also moves by word, picks characters and
  // changes clicks, so anything else that happens while it is down cancels the hold.
  // Hidden sessions stay mounted, so only the composer on screen listens.
  const root = useRef<HTMLDivElement>(null);
  const shortcut = useShortcutKeys();
  useShortcuts({ voice: () => disabled === null && onScreen(root.current) && voice.toggle() });
  const holdToTalk = usePreferences().holdToTalk;
  // Outlives the effect below, which starts anew as the recording begins.
  const holding = useRef(false);
  useEffect(() => {
    let hold: ReturnType<typeof setTimeout> | null = null;
    const disarm = () => {
      if (hold !== null) clearTimeout(hold);
      hold = null;
    };
    const down = (event: globalThis.KeyboardEvent) => {
      if (disabled !== null || !onScreen(root.current)) return;
      if (event.key === "Escape" && (voice.phase === "recording" || voice.phase === "starting")) {
        event.preventDefault();
        voice.cancel();
        return;
      }
      const inBox = area.current !== null && document.activeElement === area.current;
      if (holdToTalk && inBox && event.key === "Alt" && !event.repeat && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        disarm();
        hold = setTimeout(() => {
          hold = null;
          holding.current = true;
          voice.start();
        }, 350);
      } else {
        // Option as part of a shortcut or a special character, not a hold.
        disarm();
        if (holding.current && event.key.startsWith("Arrow")) {
          holding.current = false;
          voice.cancel();
        }
      }
    };
    const up = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Alt") return;
      disarm();
      if (holding.current) {
        holding.current = false;
        voice.stop();
      }
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    window.addEventListener("mousedown", disarm, true);
    window.addEventListener("wheel", disarm, { capture: true, passive: true });
    window.addEventListener("blur", disarm);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
      window.removeEventListener("mousedown", disarm, true);
      window.removeEventListener("wheel", disarm, { capture: true });
      window.removeEventListener("blur", disarm);
      disarm();
    };
  }, [disabled, voice.phase, holdToTalk]);

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files];
    if (attachments !== undefined && files.length > 0) {
      event.preventDefault();
      attachments.add(files);
      return;
    }
    const text = event.clipboardData.getData("text/plain");
    if (!pastesAsCard(text)) return;
    event.preventDefault();
    setPastes((now) => [...now, { key: Date.now(), text }]);
  };
  // A card taken back into the box, to edit it as text.
  const unpaste = (item: Quote) => {
    setPastes((now) => now.filter((other) => other.key !== item.key));
    setValue((now) => (now.trim() === "" ? item.text : `${now}\n\n${item.text}`));
    area.current?.focus();
  };

  return (
    <div ref={root} className="@container/composer relative mx-auto w-full max-w-(--chat-content-max-width) px-(--workspace-gutter) pb-3">
      <ComposerSurface.Shell>
        {banner}
        {past ? <HistoryList view={past} sendKeys={sendsOnEnter() ? "↵" : keysText("Mod+↵", isMacPlatform())} onPick={(index) => show(walk.entries, jump(walk.entries, walk.browsing, index, value))} /> : null}
        {menuOpen ? (
          <div id={menuId} role="listbox" aria-label={commandHints.length > 0 ? t("Commands") : named.length > 0 ? t("People and files") : t("People")} className="dropdown-glass absolute inset-x-0 bottom-full z-30 mb-2 max-h-64 overflow-y-auto rounded-xl p-1 shadow-lg">
            {hints.map((hint, index) => (
              <button
                key={hint.key}
                id={optionId(index)}
                type="button"
                tabIndex={-1}
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(hint);
                }}
                role="option"
                aria-selected={index === pick}
                onMouseEnter={() => setPick(index)}
                title={hint.usage}
                className={cn("flex w-full items-baseline gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs", index === pick ? "bg-accent text-foreground" : "text-muted-foreground")}
              >
                {/* The command and its arguments in a column of their own, so the descriptions line up. */}
                <span className="w-2/5 max-w-72 min-w-28 shrink-0 truncate font-mono">
                  <span className="font-medium text-foreground">{hint.key.startsWith("att_") ? hint.usage : hint.usage.split(" ")[0]}</span>
                  {hint.usage.includes(" ") && !hint.key.startsWith("att_") ? <span className="text-muted-foreground"> {hint.usage.slice(hint.usage.indexOf(" ") + 1)}</span> : null}
                </span>
                <span className="min-w-0 flex-1 truncate">{hint.description}</span>
              </button>
            ))}
          </div>
        ) : null}
        <ComposerSurface.Host className="after:transition-[border-color] after:duration-200 focus-within:after:border-foreground/16 motion-reduce:after:transition-none dark:focus-within:after:border-foreground/14">
          {/* With a banner attached the outline moves to Main, so the focus cue follows it there. */}
          <ComposerSurface.Main data-tour="composer" className="after:transition-[border-color] after:duration-200 focus-within:after:border-foreground/16 motion-reduce:after:transition-none dark:focus-within:after:border-foreground/14">
            <div className="relative flex flex-col">
              {attachments ? <AttachmentTray items={attachments.items} onRemove={attachments.remove} onRetry={attachments.retry} /> : null}
              {quotes.length > 0 ? (
                <ul className="flex flex-col gap-1.5 px-3 pt-3" aria-label={t("Quoted")}>
                  {quotes.map((item) => (
                    <li key={item.key} className="flex items-start gap-2 rounded-lg border-s-2 border-primary/60 bg-foreground/[0.04] py-1.5 ps-2.5 pe-1">
                      <QuoteIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <p className="line-clamp-2 min-w-0 flex-1 whitespace-pre-wrap text-xs text-muted-foreground">{item.text}</p>
                      <button type="button" aria-label={t("Remove the quote")} className="rounded-md p-0.5 text-muted-foreground hover:bg-foreground/8 hover:text-foreground" onClick={() => setQuotes((now) => now.filter((other) => other.key !== item.key))}>
                        <XIcon className="size-3.5" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : null}
              {pastes.length > 0 ? (
                <ul className="flex flex-wrap gap-1.5 px-3 pt-3" aria-label={t("Pasted text")}>
                  {pastes.map((item) => {
                    const lines = item.text.replace(/\n+$/, "").split("\n").length;
                    return (
                      <li key={item.key} className="flex max-w-64 min-w-0 items-center gap-2 rounded-lg bg-foreground/[0.04] py-1.5 ps-2 pe-1 ring-1 ring-foreground/10 ring-inset">
                        <FileTextIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                        <button type="button" className="min-w-0 flex-1 text-left" title={t("Edit as text")} onClick={() => unpaste(item)}>
                          <span className="block truncate text-xs font-medium text-foreground">{t("Pasted text")}</span>
                          <span className="block truncate text-2xs text-muted-foreground tabular-nums">
                            {t("{count} {count:line|lines}", { count: lines })} · {item.text.trim().split("\n")[0]}
                          </span>
                        </button>
                        <button type="button" aria-label={t("Remove the pasted text")} className="rounded-md p-0.5 text-muted-foreground hover:bg-foreground/8 hover:text-foreground" onClick={() => setPastes((now) => now.filter((other) => other.key !== item.key))}>
                          <XIcon className="size-3.5" />
                        </button>
                      </li>
                    );
                  })}
                </ul>
              ) : null}
              {tooLong ? (
                <p className="flex flex-wrap items-center gap-x-2 gap-y-1 px-4 pt-2 text-xs text-destructive-foreground" role="alert">
                  <span>{t("Too long to send: {count} of {max} characters", { count: text.length.toLocaleString(lang()), max: MAX_PROMPT_CHARS.toLocaleString(lang()) })}</span>
                  {attachments !== undefined && pastes.length > 0 ? (
                    <Button size="xs" variant="outline" onClick={pastesToFile}>
                      {t("Attach as a file")}
                    </Button>
                  ) : null}
                </p>
              ) : null}
              <VoiceStrip voice={voice} onOpenSettings={onOpenSettings} />
              {editing !== null ? <p className="px-4 pt-2.5 text-xs text-muted-foreground">{t("Editing the proposal · Enter sends it to the agent, Esc cancels")}</p> : null}
              <textarea
                ref={area}
                rows={1}
                value={value}
                disabled={disabled !== null}
                placeholder={shownPlaceholder}
                role="combobox"
                aria-autocomplete="list"
                aria-haspopup="listbox"
                aria-expanded={menuOpen}
                aria-controls={menuOpen ? menuId : undefined}
                aria-activedescendant={menuOpen ? optionId(pick) : undefined}
                onChange={(event) => {
                  setValue(event.target.value);
                  setDismissed(null);
                  onTyping(event.target.value);
                }}
                onKeyDown={onKeyDown}
                onPaste={onPaste}
                hidden={voice.phase === "starting" || voice.phase === "recording" || voice.phase === "transcribing"}
                className="max-h-60 min-h-12 w-full resize-none overflow-y-hidden bg-transparent px-4 pt-3.5 pb-1.5 text-sm leading-relaxed text-foreground outline-none placeholder:truncate placeholder:text-placeholder disabled:cursor-not-allowed"
              />
              <div className="flex items-center gap-0.5 px-2 pb-2">
                {attachments ? (
                  <>
                    <input
                      ref={picker}
                      type="file"
                      multiple
                      hidden
                      onChange={(event) => {
                        attachments.add([...(event.target.files ?? [])]);
                        event.target.value = "";
                      }}
                    />
                    <Tip label={t("Attach files or images (or drop them here)")} side="top">
                      <Button size="icon-xs" variant="ghost-muted" className="shrink-0 rounded-full before:rounded-full" disabled={disabled !== null} onClick={() => picker.current?.click()} aria-label={t("Attach files to the message")}>
                        <PaperclipIcon />
                      </Button>
                    </Tip>
                  </>
                ) : null}
                <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-xs text-muted-foreground">{footer}</div>
                <Tip label={voice.phase === "recording" ? t("Stop and transcribe") : holdToTalk ? isMacPlatform() ? t("Talk, or hold ⌥") : t("Talk, or hold Alt") : t("Talk")} keys={voice.phase === "recording" ? null : shortcut("voice")} side="top">
                  <Button
                    size="icon-xs"
                    variant="ghost-muted"
                    className={cn("shrink-0 rounded-full before:rounded-full", voice.phase === "recording" && "bg-destructive/12 text-destructive-foreground")}
                    disabled={disabled !== null || voice.phase === "transcribing"}
                    onClick={voice.toggle}
                    aria-pressed={voice.phase === "recording"}
                    aria-label={voice.phase === "recording" ? t("Stop and transcribe") : t("Talk")}
                  >
                    <MicIcon />
                  </Button>
                </Tip>
                {running && canStop ? (
                  <Tip label={t("Stop the run")} keys="Esc" side="top">
                    <Button size="icon-sm" variant="outline" className="shrink-0 rounded-full before:rounded-full" onClick={onStop} aria-label={t("Stop the run")}>
                      <SquareIcon className="size-3 fill-current" />
                    </Button>
                  </Tip>
                ) : null}
                <Tip label={filesBusy ? t("Waiting for the files to upload") : t("Send")} keys={filesBusy ? null : sendsOnEnter() ? "↵" : keysText("Mod+↵", isMacPlatform())} side="top">
                  <Button
                    size="icon-sm"
                    variant={canSend ? "default" : "secondary"}
                    className="ms-0.5 shrink-0 rounded-full before:rounded-full disabled:opacity-100 disabled:text-muted-foreground"
                    disabled={!canSend}
                    onClick={submit}
                    aria-label={t("Send")}
                  >
                    <ArrowUpIcon />
                  </Button>
                </Tip>
              </div>
            </div>
          </ComposerSurface.Main>
        </ComposerSurface.Host>
      </ComposerSurface.Shell>
    </div>
  );
}
