// The body of a context page, edited in place like a notebook: blocks of text, headings, lists,
// to-dos, quotes, code and pictures, a menu of them behind "/", markdown shortcuts as you type, and a
// handle to drag a block elsewhere. What it keeps is markdown, the one format agents and search read.
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import Image from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type Editor, type NodeViewProps } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { CheckSquareIcon, CodeIcon, FileIcon, GripVerticalIcon, Heading1Icon, Heading2Icon, Heading3Icon, ImageIcon, ListIcon, ListOrderedIcon, MinusIcon, QuoteIcon, TextIcon } from "lucide-react";
import { use, useEffect, useRef, useState, type ComponentType } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { TeamFilesContext } from "../files/parts";
import { prepare, useAttachment } from "~/state/attachments";
import { hub } from "~/state/hub";
import { Spinner } from "../../ui/spinner";

/** Files and pictures in a page point at the hub's attachments by this scheme. */
export const ATTACHMENT = "plural-attachment:";

function Shown({ url, alt, error }: { url: string | null; alt: string; error: boolean }) {
  return url ? (
    <img src={url} alt={alt} className="max-h-[28rem] max-w-full rounded-lg border" draggable={false} />
  ) : (
    <span className="flex h-32 w-64 items-center justify-center rounded-lg border bg-muted/40 text-xs text-muted-foreground">{error ? t("Could not load") : <Spinner />}</span>
  );
}

function Attached({ id, alt }: { id: string; alt: string }) {
  // A page shows the last version of a file.
  const { url, error } = useAttachment(id, use(TeamFilesContext)?.at ?? 0);
  return <Shown url={url} alt={alt} error={error} />;
}

function PictureView({ node }: NodeViewProps) {
  const src = String(node.attrs.src ?? "");
  const alt = String(node.attrs.alt ?? "");
  return (
    <NodeViewWrapper className="my-2">
      {src.startsWith(ATTACHMENT) ? <Attached id={src.slice(ATTACHMENT.length)} alt={alt} /> : <Shown url={src} alt={alt} error={false} />}
    </NodeViewWrapper>
  );
}

const Picture = Image.extend({ addNodeView: () => ReactNodeViewRenderer(PictureView) }).configure({ inline: false, allowBase64: false });

export interface Block {
  id: string;
  label: () => string;
  hint: () => string;
  words: string;
  Icon: ComponentType<{ className?: string }>;
  /** Only where files can be uploaded: a channel's context. */
  upload?: "image" | "file";
  run?: (editor: Editor) => void;
}

const BLOCKS: Block[] = [
  { id: "text", label: () => t("Text"), hint: () => t("Plain text"), words: "text paragraph текст", Icon: TextIcon, run: (e) => e.chain().focus().setParagraph().run() },
  { id: "h1", label: () => t("Heading 1"), hint: () => "#", words: "heading h1 title заголовок", Icon: Heading1Icon, run: (e) => e.chain().focus().setHeading({ level: 1 }).run() },
  { id: "h2", label: () => t("Heading 2"), hint: () => "##", words: "heading h2 subtitle заголовок", Icon: Heading2Icon, run: (e) => e.chain().focus().setHeading({ level: 2 }).run() },
  { id: "h3", label: () => t("Heading 3"), hint: () => "###", words: "heading h3 заголовок", Icon: Heading3Icon, run: (e) => e.chain().focus().setHeading({ level: 3 }).run() },
  { id: "bullets", label: () => t("Bulleted list"), hint: () => "-", words: "bullet list ul список", Icon: ListIcon, run: (e) => e.chain().focus().toggleBulletList().run() },
  { id: "numbers", label: () => t("Numbered list"), hint: () => "1.", words: "numbered ordered list ol список", Icon: ListOrderedIcon, run: (e) => e.chain().focus().toggleOrderedList().run() },
  { id: "todo", label: () => t("To-do list"), hint: () => "[]", words: "todo task checkbox задачи чек", Icon: CheckSquareIcon, run: (e) => e.chain().focus().toggleTaskList().run() },
  { id: "quote", label: () => t("Quote"), hint: () => ">", words: "quote blockquote цитата", Icon: QuoteIcon, run: (e) => e.chain().focus().toggleBlockquote().run() },
  { id: "code", label: () => t("Code"), hint: () => "```", words: "code snippet код", Icon: CodeIcon, run: (e) => e.chain().focus().toggleCodeBlock().run() },
  { id: "divider", label: () => t("Divider"), hint: () => "---", words: "divider rule hr line разделитель", Icon: MinusIcon, run: (e) => e.chain().focus().setHorizontalRule().run() },
  { id: "image", label: () => t("Picture"), hint: () => t("Upload"), words: "image picture photo картинка фото", Icon: ImageIcon, upload: "image" },
  { id: "file", label: () => t("File"), hint: () => t("Upload"), words: "file attachment файл", Icon: FileIcon, upload: "file" },
];

interface Slash {
  from: number;
  query: string;
  left: number;
  top: number;
}

export interface PageEditorProps {
  /** The page's markdown when it opens, and whenever somebody else changes it. */
  body: string;
  editable: boolean;
  /** Where its files go; null where files cannot be uploaded (the organization's own context). */
  channel: string | null;
  onChange: (markdown: string) => void;
  /** Enter or arrow up at the very start: back to the title. */
  onLeaveTop?: () => void;
  onError: (message: string) => void;
  /** Set once the editor exists, to put the caret in it from outside. */
  onReady?: (editor: Editor) => void;
}

/** Puts `body` in place of what is there, changing only where they differ, so that the caret stays in its words. */
function takeText(editor: Editor, body: string) {
  const { state, view, schema } = editor;
  const parsed = editor.markdown?.parse(body);
  if (parsed?.content?.length) {
    const next = schema.nodeFromJSON(parsed);
    const start = state.doc.content.findDiffStart(next.content);
    const end = state.doc.content.findDiffEnd(next.content);
    if (start === null || end === null) return;
    const overlap = Math.max(0, start - Math.min(end.a, end.b));
    const tr = state.tr.replace(start, end.a + overlap, next.slice(start, end.b + overlap));
    // Not this person's change: it is not sent back, and undo leaves it.
    if (tr.doc.eq(next)) return view.dispatch(tr.setMeta("preventUpdate", true).setMeta("addToHistory", false));
  }
  editor.commands.setContent(body, { contentType: "markdown", emitUpdate: false });
}

export function PageEditor({ body, editable, channel, onChange, onLeaveTop, onError, onReady }: PageEditorProps) {
  const [slash, setSlash] = useState<Slash | null>(null);
  const [chosen, setChosen] = useState(0);
  const [uploading, setUploading] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const pending = useRef<{ kind: "image" | "file"; from: number; to: number } | null>(null);
  // Read by the key handler, which the editor keeps from its first render.
  const teamFiles = use(TeamFilesContext);
  const files = useRef(teamFiles);
  files.current = teamFiles;
  const live = useRef({ slash, chosen, blocks: [] as Block[], onLeaveTop, onChange, choose: (_block: Block) => {} });

  const blocks = BLOCKS.filter((block) => (block.upload ? channel !== null : true)).filter((block) => {
    const words = slash?.query.toLowerCase() ?? "";
    return !words || block.label().toLowerCase().includes(words) || block.words.includes(words);
  });

  const editor = useEditor({
    extensions: [
      StarterKit.configure({ underline: false, link: { openOnClick: false, autolink: true, protocols: ["plural-attachment"] }, heading: { levels: [1, 2, 3] } }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Picture,
      Placeholder.configure({
        placeholder: ({ node, pos }) => (node.type.name === "heading" ? t("Heading") : pos === 0 ? t("Write, or press / for blocks") : t("Press / for blocks")),
        showOnlyCurrent: true,
      }),
      Markdown,
    ],
    content: body,
    contentType: "markdown",
    editable,
    immediatelyRender: true,
    shouldRerenderOnTransaction: false,
    editorProps: {
      attributes: { class: "context-page prose-page outline-none", "aria-label": t("Page body") },
      handleKeyDown: (view, event) => {
        const { slash: open, chosen: at, blocks: shown, onLeaveTop: leave, choose } = live.current;
        if (open && shown.length > 0) {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            const step = event.key === "ArrowDown" ? 1 : -1;
            setChosen((at + step + shown.length) % shown.length);
            return true;
          }
          if (event.key === "Enter" || event.key === "Tab") {
            choose(shown[at] ?? shown[0]!);
            return true;
          }
        }
        if (open && event.key === "Escape") {
          setSlash(null);
          return true;
        }
        const { $from, empty } = view.state.selection;
        if (leave && empty && $from.pos <= 1 && (event.key === "ArrowUp" || (event.key === "Backspace" && view.state.doc.textContent === ""))) {
          leave();
          return true;
        }
        return false;
      },
      handleClickOn: (_view, _pos, _node, _nodePos, event) => {
        const link = (event.target as HTMLElement).closest("a");
        const href = link?.getAttribute("href") ?? "";
        if (href.startsWith(ATTACHMENT)) {
          event.preventDefault();
          const id = href.slice(ATTACHMENT.length);
          if (files.current !== null) files.current.open(id);
          else void save(id, link?.textContent ?? "file");
          return true;
        }
        if (link && href && (event.metaKey || event.ctrlKey || !editable)) {
          event.preventDefault();
          window.open(href, "_blank", "noopener");
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: changed }) => {
      live.current.onChange(changed.getMarkdown().trimEnd());
      look(changed);
    },
    onSelectionUpdate: ({ editor: moved }) => look(moved),
    onBlur: () => setSlash(null),
  });

  /** Opens the block menu while the caret sits after a "/" typed at a word's start. */
  function look(on: Editor) {
    const { $from, empty } = on.state.selection;
    if (!empty || !on.isEditable || $from.parent.type.name === "codeBlock") return setSlash(null);
    const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "￼");
    const match = /(?:^|\s)\/([\p{L}\d-]{0,20})$/u.exec(before);
    if (!match) return setSlash(null);
    const coords = on.view.coordsAtPos($from.pos);
    const box = root.current?.getBoundingClientRect();
    const query = match[1] ?? "";
    setSlash((was) => {
      if (was?.query !== query) setChosen(0);
      return { from: $from.pos - query.length - 1, query, left: coords.left - (box?.left ?? 0), top: coords.bottom - (box?.top ?? 0) };
    });
  }

  function choose(block: Block) {
    if (!editor || !slash) return;
    const to = editor.state.selection.from;
    setSlash(null);
    if (block.upload) {
      editor.chain().focus().deleteRange({ from: slash.from, to }).run();
      pending.current = { kind: block.upload, from: slash.from, to: slash.from };
      if (picker.current) {
        picker.current.accept = block.upload === "image" ? "image/png,image/jpeg,image/webp,image/gif" : "";
        picker.current.click();
      }
      return;
    }
    editor.chain().focus().deleteRange({ from: slash.from, to }).run();
    block.run?.(editor);
  }

  async function upload(files: FileList | null) {
    const asked = pending.current;
    pending.current = null;
    if (!editor || !asked || !files?.[0] || channel === null) return;
    setUploading(true);
    try {
      const ready = await prepare(files[0]);
      const stored = await hub().upload(channel, ready.file);
      const at = Math.min(asked.from, editor.state.doc.content.size);
      if (stored.kind === "image") {
        editor.chain().focus().insertContentAt(at, { type: "image", attrs: { src: `${ATTACHMENT}${stored.id}`, alt: stored.name } }).run();
      } else {
        editor
          .chain()
          .focus()
          .insertContentAt(at, { type: "paragraph", content: [{ type: "text", text: `📎 ${stored.name}`, marks: [{ type: "link", attrs: { href: `${ATTACHMENT}${stored.id}` } }] }] })
          .run();
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
    }
  }

  live.current = { slash, chosen, blocks, onLeaveTop, onChange, choose };

  // The picked block stays in view as the arrows move through a list longer than the menu.
  useEffect(() => {
    menu.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [chosen, slash?.query]);
  useEffect(() => {
    if (editor && onReady) onReady(editor);
  }, [editor, onReady]);
  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);
  // Somebody else changed the page: take their text, unless it is what is already here. `body` is this person's own
  // for as long as any of it is unsent.
  useEffect(() => {
    if (editor && editor.getMarkdown().trim() !== body.trim()) takeText(editor, body);
  }, [editor, body]);

  return (
    <div ref={root} className="relative">
      {editor && editable ? (
        <DragHandle editor={editor} className="context-drag">
          <span className="flex h-6 w-5 cursor-grab items-center justify-center rounded text-muted-foreground/70 hover:bg-muted hover:text-foreground" title={t("Drag to move")}>
            <GripVerticalIcon className="size-4" />
          </span>
        </DragHandle>
      ) : null}
      <EditorContent editor={editor} />
      {uploading ? (
        <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
          <Spinner size="sm" />
          {t("Uploading…")}
        </p>
      ) : null}
      <input ref={picker} type="file" hidden onChange={(event) => void upload(event.currentTarget.files).finally(() => (event.currentTarget.value = ""))} />
      {slash && blocks.length > 0 ? (
        <div ref={menu} role="listbox" aria-label={t("Blocks")} className="absolute z-20 mt-1 max-h-80 w-72 overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg" style={{ left: Math.max(0, slash.left - 8), top: slash.top }} onMouseDown={(event) => event.preventDefault()}>
          <p className="px-2 pt-1 pb-1.5 text-2xs font-medium text-muted-foreground">{t("Blocks")}</p>
          {blocks.map((block, index) => (
            <button
              key={block.id}
              type="button"
              role="option"
              aria-selected={index === chosen}
              onMouseEnter={() => setChosen(index)}
              onClick={() => choose(block)}
              className={cn("flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-start text-sm", index === chosen ? "bg-accent text-accent-foreground" : "hover:bg-accent/60")}
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-md border bg-background">
                <block.Icon className="size-4" />
              </span>
              <span className="min-w-0 flex-1 truncate">{block.label()}</span>
              <span className="text-2xs text-muted-foreground">{block.hint()}</span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** Saves an attachment of a page to the computer. */
async function save(id: string, name: string) {
  const { mime, data } = await hub().attachment(id, true);
  const bytes = Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
  const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name.replace(/^📎\s*/, "");
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
