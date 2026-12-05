// Where the note about a picked part goes: under it, or over it when there is no room below.
export const NOTE_WIDTH = 320;
const NOTE_HEIGHT = 150;
const GAP = 8;

export interface Placed {
  /** Where the frame's top-left corner is inside the box, and how much the frame is shrunk. */
  left: number;
  top: number;
  scale: number;
}

export function notePlace(rect: { left: number; top: number; bottom: number }, box: { width: number; height: number }, frame: Placed = { left: 0, top: 0, scale: 1 }) {
  const above = frame.top + rect.top * frame.scale;
  const below = frame.top + rect.bottom * frame.scale + GAP;
  const left = frame.left + rect.left * frame.scale;
  return {
    left: Math.max(GAP, Math.min(box.width - NOTE_WIDTH - GAP, left)),
    top: below + NOTE_HEIGHT <= box.height ? Math.max(GAP, below) : Math.max(GAP, Math.min(box.height - NOTE_HEIGHT - GAP, above - NOTE_HEIGHT - GAP)),
  };
}
