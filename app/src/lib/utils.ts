// Adapted from T3 Code (https://github.com/pingdotgg/t3code), MIT License.
import { type CxOptions, cx } from "class-variance-authority";
import { extendTailwindMerge } from "tailwind-merge";

// Register extra font sizes so tailwind-merge does not treat text-2xs as a colour.
const twMerge = extendTailwindMerge({
  extend: { theme: { text: ["2xs", "3xs", "4xs", "5xs"] } },
});

export function cn(...inputs: CxOptions) {
  return twMerge(cx(inputs));
}

export function isMacPlatform(platform: string = navigator.platform): boolean {
  return /mac/i.test(platform);
}

/** A label from elsewhere (the shared client's lowercase names) as the UI shows it: first letter capital. */
export function sentenceCase(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}
