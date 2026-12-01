// A pastel colour for each person, taken from the whole hue circle so two people rarely look alike.
// Lightness and saturation vary a little on top of the hue, and stay readable on the dark theme.
export function colorFor(id: string): string {
  let hash = 2166136261;
  for (const char of id) {
    hash = Math.imul(hash ^ char.charCodeAt(0), 16777619) >>> 0;
  }
  const hue = hash % 360;
  const saturation = 60 + ((hash >>> 9) % 25);
  const lightness = 68 + ((hash >>> 17) % 12);
  return `hsl(${hue} ${saturation}% ${lightness}%)`;
}
