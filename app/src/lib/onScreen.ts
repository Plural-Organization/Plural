// What the person sees and a key press is for: hidden sessions stay mounted, and one under a channel is inert.

export const onScreen = (element: HTMLElement | null): boolean => element !== null && element.offsetParent != null && element.closest("[inert]") === null;

/** A lesson's card stands beside the app and is about using it, so it does not take the keys as a dialog does. */
export const DIALOGS = '[role="dialog"]:not(.guide-card), [role="alertdialog"]';
