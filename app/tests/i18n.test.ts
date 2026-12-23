// Every text the app passes to `t` is there in each language: one left out shows in English.
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, test } from "vitest";
import { kk } from "../src/i18n/kk.ts";
import { ru } from "../src/i18n/ru.ts";
import { zh } from "../src/i18n/zh.ts";
import { LESSONS } from "../src/lib/lessons.ts";

const DICTIONARIES = { ru, kk, zh };
// The same in every language.
const NAMES = new Set(["Aero", "Chrome", "GitHub", "Google", "Hacker News", "Iridescent", "Product Hunt", "X", "github.com/settings/tokens"]);

/** The app as the compiler sees it, so a label is found where it is written: in a map, in a list, in either half of a choice. */
function said(): { texts: Set<string>; words: string[] } {
  const app = fileURLToPath(new URL("..", import.meta.url));
  const read = ts.getParsedCommandLineOfConfigFile(`${app}tsconfig.json`, {}, { ...ts.sys, onUnRecoverableConfigFileDiagnostic: () => undefined })!;
  const program = ts.createProgram(read.fileNames, { ...read.options, noEmit: true, incremental: false, composite: false, tsBuildInfoFile: undefined });
  const checker = program.getTypeChecker();
  const files = program.getSourceFiles().filter((file) => file.fileName.startsWith(`${app}src/`) && !/\/i18n\/|\.test\./.test(file.fileName));
  const each = (visit: (node: ts.Node) => void) => {
    const walk = (node: ts.Node): void => {
      visit(node);
      ts.forEachChild(node, walk);
    };
    files.forEach(walk);
  };

  // What the app writes into each property, by where the property is declared.
  const written = new Map<ts.Node, ts.Expression[]>();
  each((node) => {
    if (!ts.isObjectLiteralExpression(node)) return;
    const wanted = checker.getContextualType(node);
    const types = wanted === undefined ? [] : wanted.isUnion() ? wanted.types : [wanted];
    for (const property of node.properties) {
      if (!ts.isPropertyAssignment(property) || ts.isComputedPropertyName(property.name)) continue;
      const name = property.name.text;
      for (const at of new Set<ts.Node>([property, ...types.flatMap((type) => type.getProperty(name)?.declarations ?? [])])) written.set(at, [...(written.get(at) ?? []), property.initializer]);
    }
  });

  const declared = (node: ts.Node): readonly ts.Declaration[] => {
    const symbol = checker.getSymbolAtLocation(node);
    return (symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol)?.declarations ?? [];
  };
  const bare = (node: ts.Expression): ts.Expression => (ts.isParenthesizedExpression(node) || ts.isAsExpression(node) || ts.isNonNullExpression(node) || ts.isSatisfiesExpression(node) ? bare(node.expression) : node);
  const textsOf = (given: ts.Expression, depth = 0): string[] => {
    const node = bare(given);
    const deeper = (next: ts.Expression) => textsOf(next, depth + 1);
    if (depth > 8) return [];
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isConditionalExpression(node)) return [...deeper(node.whenTrue), ...deeper(node.whenFalse)];
    // After `??` comes the key itself, for one the map does not know yet: only a text written there counts.
    if (ts.isBinaryExpression(node)) return [...deeper(node.left), ...(ts.isStringLiteralLike(bare(node.right)) ? deeper(node.right) : [])];
    if (ts.isElementAccessExpression(node)) {
      const map = declared(bare(node.expression)).flatMap((at) => (ts.isVariableDeclaration(at) && at.initializer ? [bare(at.initializer)] : []))[0];
      if (map && ts.isObjectLiteralExpression(map)) return map.properties.flatMap((property) => (ts.isPropertyAssignment(property) ? deeper(property.initializer) : []));
      if (map && ts.isArrayLiteralExpression(map)) return map.elements.flatMap(deeper);
    }
    const type = checker.getTypeAtLocation(node);
    const literals = (type.isUnion() ? type.types : [type]).flatMap((part) => (part.isStringLiteral() ? [part.value] : []));
    if (literals.length > 0) return literals;
    return declared(ts.isPropertyAccessExpression(node) ? node.name : node).flatMap((at) => [...(ts.isVariableDeclaration(at) && at.initializer ? deeper(at.initializer) : []), ...(written.get(at) ?? []).flatMap(deeper)]);
  };

  const texts = new Set<string>();
  const words: string[] = [];
  each((node) => {
    if (!ts.isCallExpression(node) || !ts.isIdentifier(node.expression) || !/^tx?$/.test(node.expression.text) || node.arguments[0] === undefined) return;
    const values = node.arguments[1];
    for (const text of textsOf(node.arguments[0])) {
      if (/\p{L}/u.test(text) && !NAMES.has(text)) texts.add(text);
      if (values === undefined || !ts.isObjectLiteralExpression(values)) continue;
      const every = [text, ...Object.values(DICTIONARIES).map((dictionary) => dictionary[text] ?? "")].join("\n");
      for (const property of values.properties) {
        if (property.name === undefined || !ts.isIdentifier(property.name) || !every.includes(`{${property.name.text}:`)) continue;
        const value = ts.isPropertyAssignment(property) ? property.initializer : property.name;
        if (!(checker.getTypeAtLocation(value).flags & ts.TypeFlags.NumberLike)) words.push(text);
      }
    }
  });
  return { texts, words };
}

const { texts, words } = said();

test.each(Object.entries(DICTIONARIES))("%s has every text", (_, dictionary) => {
  // Fewer would mean that the texts are no longer found.
  expect(texts.size).toBeGreaterThan(1500);
  expect([...texts].filter((text) => !(text in dictionary))).toEqual([]);
});

test("a word that changes with a number is given the number, not its digits", () => {
  expect(words).toEqual([]);
});

test.each(Object.entries(DICTIONARIES))("%s has every lesson", (_, dictionary) => {
  const lessons = LESSONS.flatMap((lesson) => [lesson.title, lesson.note, ...lesson.steps.flatMap((step) => [step.title, step.text, ...(step.wait ?? []).flatMap((wait) => [wait.title, wait.text])])]);
  expect(lessons.filter((text) => !(text in dictionary))).toEqual([]);
});
