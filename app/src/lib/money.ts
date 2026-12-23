import { lang } from "~/i18n";

/** Whole dollars as the language groups them: 1,152 in English, 1 152 in Russian. */
export const money = (dollars: number) => new Intl.NumberFormat(lang()).format(dollars);
