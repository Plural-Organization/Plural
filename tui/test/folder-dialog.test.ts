import { expect, test } from "bun:test";
import { chooseWorkFolder, pickFolderNative } from "../src/folder-dialog";

test("the Mac dialog is Finder and its path is the choice", async () => {
  const calls: string[] = [];
  const chosen = await pickFolderNative("darwin", async (command) => {
    calls.push(command);
    return { code: 0, out: "/tmp" };
  });
  expect(calls).toEqual(["osascript"]);
  expect(chosen).toBe("/tmp");
});

test("closing the dialog is no choice, a missing dialog is unavailable", async () => {
  expect(await pickFolderNative("darwin", async () => ({ code: 1, out: "" }))).toBeNull();
  expect(await pickFolderNative("linux", async () => null)).toBe("unavailable");
});

test("linux tries kdialog when zenity is missing", async () => {
  const tried: string[] = [];
  const chosen = await pickFolderNative("linux", async (command) => {
    tried.push(command);
    return command === "zenity" ? null : { code: 0, out: "/tmp" };
  });
  expect(tried).toEqual(["zenity", "kdialog"]);
  expect(chosen).toBe("/tmp");
});

test("without a dialog the person types the folder, and enter keeps this one", async () => {
  const none = async () => "unavailable" as const;
  expect(await chooseWorkFolder("/tmp", none, async () => "")).toBe("/tmp");
  expect(await chooseWorkFolder("/tmp", none, async () => "/nonexistent-folder-x")).toBeNull();
});

test("a chosen folder is used as it is", async () => {
  expect(await chooseWorkFolder("/x", async () => "/tmp", async () => "never")).toBe("/tmp");
});
