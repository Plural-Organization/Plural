// A logo must fit what the hub takes, also where the browser cannot write WebP.
import { expect, test, vi } from "vitest";

test("a logo too big as a PNG is written as a JPEG", async () => {
  let png = "data:image/png;base64,AAAA";
  // The module loader needs `URL` itself, so only these two are replaced.
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:x");
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
  vi.stubGlobal("Image", class {
    width = 200;
    height = 100;
    onload = () => {};
    set src(_: string) {
      queueMicrotask(() => this.onload());
    }
  });
  vi.stubGlobal("document", {
    createElement: () => ({ getContext: () => null, toDataURL: (type: string) => (type === "image/jpeg" ? "data:image/jpeg;base64,AAAA" : png) }),
  });
  const { logoPicture } = await import("../src/lib/picture.ts");
  expect(await logoPicture({} as File)).toBe(png);
  png = `data:image/png;base64,${"A".repeat(48_000)}`;
  expect(await logoPicture({} as File)).toBe("data:image/jpeg;base64,AAAA");
});
