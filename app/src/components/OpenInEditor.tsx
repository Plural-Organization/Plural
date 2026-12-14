// "Open in Cursor": a session's folder, or one file of it, in a code editor installed on this computer.
// The editor used last is the button; the others are behind the arrow. Nothing shows where no editor
// was found, or in the browser, which cannot start one.
import { cn } from "~/lib/utils";
import { ChevronDownIcon, CodeXmlIcon } from "lucide-react";
import { createContext, use, useEffect, useState } from "react";
import { t } from "~/i18n";
import { shell } from "~/platform";
import { Button } from "./ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import { Tip } from "./ui/tip";

export interface Editor {
  id: string;
  name: string;
  /** The editor's own icon as a picture, where this computer could read it. */
  icon?: string | null;
}

/** The editor's icon as installed here; a plain code glyph where there is none. */
function EditorIcon({ editor, muted = false }: { editor: Editor; muted?: boolean }) {
  // In the header, muted until hovered so a brand-coloured icon does not outshine the title beside it;
  // the menu is in a portal, outside that hover group, so its icons are never muted.
  return editor.icon ? <img src={editor.icon} alt="" aria-hidden className={cn("size-4 shrink-0", muted && "opacity-60 grayscale transition-[opacity,filter] group-hover/editor:opacity-100 group-hover/editor:grayscale-0")} draggable={false} /> : <CodeXmlIcon />;
}

/** The room of the hosted session on screen, for what is shown beside the chat to open its folder's files in an editor. */
export const EditorRoom = createContext<string | null>(null);

const KEY = "plural.desktop.editor";
let found: Promise<Editor[]> | null = null;

/** The editors on this computer, looked for once, with the one this person used last first. */
export function useEditors(): { editors: Editor[]; preferred: Editor | null; remember: (id: string) => void } {
  const [editors, setEditors] = useState<Editor[]>([]);
  const [last, setLast] = useState<string | null>(() => {
    try {
      return localStorage.getItem(KEY);
    } catch {
      return null;
    }
  });
  useEffect(() => {
    let alive = true;
    found ??= shell()
      .editors()
      .catch(() => []);
    void found.then((list) => {
      if (alive) setEditors(list);
    });
    return () => {
      alive = false;
    };
  }, []);
  const remember = (id: string) => {
    setLast(id);
    try {
      localStorage.setItem(KEY, id);
    } catch {
      // Only remembers the choice.
    }
  };
  return { editors, preferred: editors.find((item) => item.id === last) ?? editors[0] ?? null, remember };
}

export function OpenInEditor({ room, file = null, line = null, compact = false, onProblem }: { room: string; file?: string | null; line?: number | null; compact?: boolean; onProblem?: (text: string) => void }) {
  const { editors, preferred, remember } = useEditors();
  if (preferred === null) return null;
  const open = (editor: Editor) => {
    remember(editor.id);
    void shell()
      .openInEditor(editor.id, room, file, line)
      .then((problem) => {
        if (problem !== "") onProblem?.(t("{editor} did not open: {problem}", { editor: editor.name, problem }));
      });
  };
  const label = t("Open in {editor}", { editor: preferred.name });
  // The arrow offers the other editors.
  const split = editors.length > 1;
  return (
    <div className="group/editor no-drag flex shrink-0 items-center">
      <Tip label={file === null ? label : `${label} · ${file}`}>
        <Button size="xs" variant="ghost-muted" className={split ? "rounded-e-none" : undefined} aria-label={label} onClick={() => open(preferred)}>
          <EditorIcon editor={preferred} muted />
          {compact ? null : <span className="hidden @2xl/chat:inline">{preferred.name}</span>}
        </Button>
      </Tip>
      {split ? (
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="ghost-muted" className="w-4 rounded-s-none px-0 opacity-0 transition-opacity group-hover/editor:opacity-100 data-popup-open:opacity-100 focus-visible:opacity-100" aria-label={t("Open in another editor")} />}>
            <ChevronDownIcon className="size-3 opacity-70" />
          </MenuTrigger>
          <MenuPopup align="end" className="min-w-48">
            <MenuGroup>
              <MenuGroupLabel>{t("Open in")}</MenuGroupLabel>
              {editors.map((editor) => (
                <MenuItem key={editor.id} onClick={() => open(editor)}>
                  <EditorIcon editor={editor} /> {editor.name}
                </MenuItem>
              ))}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}
