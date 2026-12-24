import { expect, test, vi } from "vitest";
import { askedBeside } from "../src/components/NameTip.tsx";

vi.mock("~/platform", () => ({ folderName: (folder: string) => folder }));

test("a short name stands above the first prompt", () => {
  expect(askedBeside("Login loop", "please fix the login")).toEqual({ title: "Login loop", asked: "please fix the login" });
});

test("a title that is the prompt's cut start is told whole, once", () => {
  expect(askedBeside("please fix  the…", "please fix the login")).toEqual({ title: "please fix the login", asked: null });
  expect(askedBeside("fix it", "fix it")).toEqual({ title: "fix it", asked: null });
});

test("without the prompt the title stands alone", () => {
  expect(askedBeside("Login loop", undefined)).toEqual({ title: "Login loop", asked: null });
});
