// Making a vault shows its recovery passphrase once (Settings → Vaults), and leaving that page loses
// it. Whatever leaves it asks here first: Settings itself, Back (router.ts), and the desktop app's
// commands (desktop.ts). In a file of its own, so none of them has to load Settings for it.

/** A recovery passphrase is showing. */
export const losing = (): boolean => !!document.querySelector(".recovery");

/** Whether the page may be left: yes, unless that loses a recovery passphrase the user hasn't saved. */
export const mayLeave = (): boolean => !losing() || confirm("The recovery passphrase won't be shown again. Have you saved it?");
