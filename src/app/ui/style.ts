// The few looks every page shares.
/** A quiet surface, dark enough to read on while the gold moves behind it. */
export const sheet = "rounded-2xl border border-line bg-sheet";
/** Where Mihak itself speaks. */
export const voice = "rounded-2xl border border-gold/25 bg-voice";

const button = "inline-flex min-h-11 cursor-pointer items-center justify-center rounded-full px-5 text-sm transition-colors duration-200 disabled:cursor-default disabled:opacity-50";
export const primary = `${button} bg-gold text-on-gold hover:bg-gold-light`;
export const secondary = `${button} border border-edge hover:border-gold hover:text-gold-light`;
// pointer-coarse: a finger is less exact than a mouse, so it gets 44px to aim at.
export const quiet = "inline-flex cursor-pointer whitespace-nowrap items-center text-sm pointer-coarse:min-h-11 text-soft underline decoration-edge underline-offset-4 transition-colors hover:text-ink hover:decoration-gold disabled:opacity-50";
/** A link that stands on its own, not inside a sentence. */
export const lone = "inline-flex items-center underline underline-offset-4 pointer-coarse:min-h-11";
// Under 16px, an iPhone zooms the whole page in when a field is tapped.
export const input = "min-h-11 rounded-lg border border-edge bg-field px-3 text-sm pointer-coarse:text-base text-ink transition-colors placeholder:text-soft hover:border-soft";
export const problem = "text-sm text-stop empty:hidden";
