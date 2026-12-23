// Making room in the context by hand: both buttons rest while it is being done.
import { renderToStaticMarkup } from "react-dom/server";
import type { SessionState } from "@plural/client";
import { expect, test, vi } from "vitest";
import { ContextMap } from "../src/components/chat/ContextMap.tsx";
import { SpendBanners } from "../src/components/chat/SpendBanners.tsx";

vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn() }));
vi.mock("~/i18n", async () => ({ lang: () => "en", ...(await import("./i18nMock.ts")) }));

const context = { tokens: 150_000, window: 200_000, compact_at: 0.9, parts: [] } as unknown as NonNullable<SessionState["context"]>;
const state = { context, usage: [], run: null } as unknown as SessionState;
const button = (html: string, label: string) => new RegExp(`<button[^>]*>${label}</button>`).exec(html)?.[0];

test("a context being compacted is not compacted a second time", () => {
  for (const compacting of [false, true]) {
    const off = expect.stringContaining('disabled=""');
    const banner = button(renderToStaticMarkup(<SpendBanners state={state} isHost compacting={compacting} budget={null} send={() => undefined} onRaise={() => undefined} />), "Compact");
    const map = button(renderToStaticMarkup(<ContextMap context={context} isHost compacting={compacting} send={() => undefined} />), "Compact now");
    expect([banner, map]).toEqual(compacting ? [off, off] : [expect.not.stringContaining('disabled=""'), expect.not.stringContaining('disabled=""')]);
  }
});
