import { lang } from "~/i18n";

/** Whole dollars as the language groups them: 1,152 in English, 1 152 in Russian. */
export const money = (dollars: number) => new Intl.NumberFormat(lang()).format(dollars);

/** Dollars and cents as somebody typed them, "$1,000", "2.5" or "2,5"; null where that is no amount. A comma
 * before the last one or two digits is a decimal one, any other parts the thousands. */
export function typedMoney(text: string): number | null {
  const plain = text.replace(/[$\s]/g, "");
  const cents = /^(.*),(\d{1,2})$/.exec(plain);
  const dollars = Number(cents ? `${cents[1]!.replace(/[.,]/g, "")}.${cents[2]}` : plain.replaceAll(",", ""));
  return Number.isFinite(dollars) && dollars > 0 ? Math.round(dollars * 100) / 100 : null;
}
