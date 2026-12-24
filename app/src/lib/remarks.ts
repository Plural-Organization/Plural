// What a person says about a colleague's work (ADR 0060). It is put on a line of the pull request, and the lines move
// when more is sent: where a remark goes is worked out from the change as it is when the remarks are sent.
import type { LineRemark } from "@plural/client";
import { plain, type Piece } from "./chapters";
import { parseDiff, type DiffLine } from "./diff";

/** A remark not sent yet. */
export interface Draft {
  id: string;
  /** The file, or the chapter's first one. */
  path: string;
  /** The line it is about; null for a file or a chapter as a whole. */
  line: DiffLine | null;
  /** The chapter it is about, by its title. */
  chapter: string | null;
  text: string;
}

const linesOf = (pieces: readonly Piece[]): DiffLine[] => pieces.flatMap((piece) => (piece.hunk === null ? [] : parseDiff(piece.hunk).lines.filter((line): line is DiffLine => line.kind !== "hunk")));

/** Whether there is a line to put a remark on. */
export const hasLines = (pieces: readonly Piece[]): boolean => pieces.some((piece) => piece.hunk !== null);

/** The line of `lines` a remark was written about: the same words on the same side, the closest one. */
function sameLine(lines: readonly DiffLine[], wanted: DiffLine): DiffLine | null {
  const old = wanted.kind === "del";
  const number = (line: DiffLine) => (old ? line.old : line.new) ?? 0;
  const found = lines.filter((line) => (line.kind === "del") === old && line.text === wanted.text);
  return found.sort((a, b) => Math.abs(number(a) - number(wanted)) - Math.abs(number(b) - number(wanted)))[0] ?? null;
}

/** The remarks as the pull request takes them. One whose line is gone goes to the first change of its file and says what it was about. */
export function toSend(drafts: readonly Draft[], pieces: readonly Piece[]): LineRemark[] {
  const all = pieces.filter((piece) => piece.hunk !== null);
  return drafts.flatMap((draft) => {
    const own = all.filter((piece) => piece.file.path === draft.path);
    const lines = linesOf(own);
    const exact = draft.line === null ? null : sameLine(lines, draft.line);
    const place = own[0] ?? all[0];
    const line = exact ?? linesOf(place === undefined ? [] : [place]).find((item) => item.kind !== "ctx");
    if (place === undefined || line === undefined) return [];
    const about = [own.length === 0 ? draft.path : "", draft.chapter === null ? "" : plain(draft.chapter), draft.line !== null && exact === null ? draft.line.text.trim() : ""].filter((part) => part !== "").map((part) => `> ${part}\n`);
    return [{ path: place.file.path, line: (line.kind === "del" ? line.old : line.new)!, old: line.kind === "del", text: `${about.join(">\n")}${about.length === 0 ? "" : "\n"}${draft.text}` }];
  });
}
