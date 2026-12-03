// Linear trimming for text that comes from outside. The regex forms (`/x+$/`) backtrack quadratically
// on a long run of x that does not end the string, so these walk the string once instead.

/** Drops every trailing `char` (a single character). */
export function trimEndChar(text: string, char: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end -= 1;
  return end === text.length ? text : text.slice(0, end);
}

/** Drops every leading and trailing `char` (a single character). */
export function trimChar(text: string, char: string): string {
  let start = 0;
  let end = text.length;
  while (start < end && text[start] === char) start += 1;
  while (end > start && text[end - 1] === char) end -= 1;
  return start === 0 && end === text.length ? text : text.slice(start, end);
}
