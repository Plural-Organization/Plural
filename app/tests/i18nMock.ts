// English `t` for tests, with the `{count:one|many}` forms the app's `t` picks by number.
export function t(text: string, values: Record<string, string | number> = {}): string {
  return text
    .replace(/\{(\w+):([^{}]*)\}/g, (match, name: string, forms: string) => {
      const count = values[name];
      if (typeof count !== "number") return match;
      const [one, many] = forms.split("|");
      return (count === 1 ? one : (many ?? one)) ?? "";
    })
    .replace(/\{(\w+)\}/g, (match, name: string) => (name in values ? String(values[name]) : match));
}
