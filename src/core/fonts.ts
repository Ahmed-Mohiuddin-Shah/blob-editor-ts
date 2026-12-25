/** Classic meme display face. Anton first: it is bundled everywhere, so every renderer gives the same picture. */
export const MEME_FONT = "Anton";
export const MEME_FONT_STACK = "Anton, Impact, Haettenschweiler, Arial Black, sans-serif";
/** Baseline below the text's centre, in em: Anton's (ascent - descent) / 2, scaled to one em. */
export const MEME_FONT_BASELINE = 0.2814;

export const isMemeFont = (font: string) => font === MEME_FONT || font === "Impact";
