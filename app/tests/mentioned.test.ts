import { expect, test } from "vitest";
import { mentionParts } from "../src/components/chat/Mentioned";

const names = [
  { name: "Vlad", me: false },
  { name: "Vlad Kudinov", me: true },
  { name: "plrl", me: false },
];

test("a name of several words is marked whole, the longest name winning", () => {
  expect(mentionParts("hi @Vlad Kudinov, look", names)).toEqual([{ text: "hi " }, { text: "@Vlad Kudinov", mention: names[1] }, { text: ", look" }]);
});

test("case does not matter, and the text keeps its own", () => {
  expect(mentionParts("@PLRL do it", names)[0]).toEqual({ text: "@PLRL", mention: names[2] });
});

test("an address or an unknown name stays text", () => {
  expect(mentionParts("mail a@Vlad or @Bob or @Vladimir", names)).toEqual([{ text: "mail a@Vlad or @Bob or @Vladimir" }]);
});
