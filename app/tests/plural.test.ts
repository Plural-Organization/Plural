// A count's word takes the form the language needs: Russian has three, English two, Chinese one.
import { beforeAll, expect, test, vi } from "vitest";

vi.mock("~/lib/analytics", () => ({ trackSetting: vi.fn() }));

let i18n: typeof import("../src/i18n");

beforeAll(async () => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => store.get(key) ?? null, setItem: (key: string, value: string) => store.set(key, value) });
  vi.stubGlobal("navigator", { language: "en" });
  vi.stubGlobal("document", { documentElement: { lang: "en" } });
  i18n = await import("../src/i18n");
});

const ran = (count: number) => i18n.t("ran {count} {count:command|commands}", { count });

test("English picks one or many", () => {
  i18n.setLang("en");
  expect([ran(1), ran(3), ran(5)]).toEqual(["ran 1 command", "ran 3 commands", "ran 5 commands"]);
});

test("Russian picks each of its three forms", () => {
  i18n.setLang("ru");
  expect([ran(1), ran(3), ran(5), ran(21)]).toEqual(["выполнена 1 команда", "выполнены 3 команды", "выполнено 5 команд", "выполнена 21 команда"]);
});

test("Chinese has one form", () => {
  i18n.setLang("zh");
  expect(ran(5)).toBe("运行 5 条命令");
});

test("a value that is not a number leaves the forms alone", () => {
  i18n.setLang("en");
  expect(i18n.t("{count:a|b}", { count: "x" })).toBe("{count:a|b}");
});

test("text not translated yet takes English forms, whatever the language", () => {
  i18n.setLang("ru");
  expect(i18n.t("{count} {count:apple|apples}", { count: 21 })).toBe("21 apples");
});
