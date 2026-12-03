// Stand-ins for T3 Code helpers the copied UI primitives call: no translations, no window
// controls overlay, and spinning icons that always animate.

type Vars = Record<string, unknown>;

/** T3 Code translates its strings; Plural's desktop app is English for now. */
export function useGT(): (text: string, vars?: Vars) => string {
  return (text) => text;
}

/** Height of a native titlebar drawn over the page; the app draws its own, so none. */
export function useNativeTitlebarHeight(): number {
  return 0;
}

export function observeVisibleAnimation(_element: Element | null): void {}
