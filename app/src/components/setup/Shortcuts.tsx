// The keys of every shortcut: click one, press the new keys.
import { RotateCcwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { ACTIONS, defaultKeys, pressed, refusal, SHORTCUTS, keysText, type Action, type Refusal } from "~/lib/shortcuts";
import { isMacPlatform } from "~/lib/utils";
import { shell } from "~/platform";
import { setPreferences } from "~/state/preferences";
import { setShortcut, setSystemShortcuts, shortcuts, useShortcutKeys, useSystemShortcuts } from "~/state/shortcuts";
import { Button } from "../ui/button";
import { Outcome, Page, ResetButton, Row, Section } from "./SettingsKit";

function explain(refused: Refusal): string {
  const mac = isMacPlatform();
  if (refused.why === "used") return t("“{action}” already has these keys.", { action: t(SHORTCUTS[refused.by].label) });
  if (refused.why === "reserved") return t("The system or the app already uses these keys. Try others.");
  return t("Add {keys} to it, so that typing stays typing.", { keys: mac ? "⌘, ⌃, ⌥" : "Ctrl, Alt" });
}

export function Shortcuts() {
  const keys = useShortcutKeys();
  const { quick } = useSystemShortcuts();
  const { kind, can } = shell();
  const desktop = kind === "desktop";
  const [recording, setRecording] = useState<Action | null>(null);
  const [refused, setRefused] = useState<{ action: Action; text: string } | null>(null);
  const current = shortcuts();

  useEffect(() => {
    if (recording === null) return;
    setSystemShortcuts({ recording: true });
    const down = (event: KeyboardEvent) => {
      if (event.key === "Tab") return;
      // Nothing else hears it: not the shortcut that has these keys now, not the sheet's Escape, not the menu.
      event.preventDefault();
      event.stopImmediatePropagation();
      const mac = isMacPlatform();
      const done = (next: string | null) => {
        if (next !== null) setShortcut(recording, next);
        setRefused(null);
        setRecording(null);
      };
      if (event.key === "Escape") return done(null);
      if ((event.key === "Backspace" || event.key === "Delete") && !event.metaKey && !event.ctrlKey && !event.altKey) return done("");
      const next = pressed(event, mac);
      if (next === null) return;
      const why = refusal(next, recording, shortcuts());
      if (why === null) return done(next);
      setRefused({ action: recording, text: `${keysText(next, mac)} — ${explain(why)}` });
    };
    window.addEventListener("keydown", down, true);
    return () => {
      window.removeEventListener("keydown", down, true);
      setSystemShortcuts({ recording: false });
    };
  }, [recording]);

  return (
    <Page
      title="Shortcuts"
      note="Click a shortcut and press the new keys. Backspace turns it off, Esc leaves it as it was."
      action={
        <ResetButton
          onReset={() => {
            setRecording(null);
            setRefused(null);
            setPreferences({ keys: {} });
          }}
        />
      }
    >
      <Section>
        {ACTIONS.filter((action) => action !== "terminal" || can.terminal).map((action) => {
          const { label } = SHORTCUTS[action];
          const original = defaultKeys(action, isMacPlatform());
          const problem =
            refused?.action === action
              ? refused.text
              : action !== "quick-prompt" || !desktop || current[action] === ""
                ? null
                : quick === "taken"
                  ? t("Another app has these keys. Pick others.")
                  : quick === "env"
                    ? t("PLURAL_QUICK_SHORTCUT sets these keys on this computer.")
                    : null;
          return (
            <Row key={action} title={label} note={desktop && action === "quick-prompt" ? "Works from any app while Plural is open." : undefined} footer={problem === null ? null : <Outcome tone="danger">{problem}</Outcome>}>
              {current[action] === original ? null : (
                <Button size="icon-sm" variant="ghost-muted" aria-label={t("Back to {keys}", { keys: keysText(original, isMacPlatform()) })} title={t("Back to {keys}", { keys: keysText(original, isMacPlatform()) })} onClick={() => setShortcut(action, null)}>
                  <RotateCcwIcon />
                </Button>
              )}
              <Button
                size="sm"
                variant="outline"
                className="min-w-28 tabular-nums"
                aria-label={`${t(label)}: ${keys(action) ?? t("Off")}`}
                aria-pressed={recording === action}
                onClick={() => {
                  setRefused(null);
                  setRecording(recording === action ? null : action);
                }}
                onBlur={() => setRecording((now) => (now === action ? null : now))}
              >
                {recording === action ? t("Press keys…") : (keys(action) ?? t("Off"))}
              </Button>
            </Row>
          );
        })}
      </Section>
    </Page>
  );
}
