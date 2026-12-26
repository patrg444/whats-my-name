// How names are compared. The page loads this as well, so it must never hold a name from the game.
const PLAIN = { æ: 'ae', œ: 'oe', ø: 'o', ß: 'ss', ð: 'd', đ: 'd', þ: 'th', ł: 'l', ı: 'i' };
const bare = text => text.replace(/[^\p{L}\p{M}\p{N}]|[\u02BB-\u02BD]|\p{Default_Ignorable_Code_Point}/gu, '');

/** Names with the same key are the same name. Capitals, spaces and punctuation make no difference; accents do. */
export const exactKey = text => bare(bare(text).normalize('NFKC').toLowerCase()).normalize('NFC');

/** The same key with the accents taken off. */
export const looseKey = text => exactKey(text).normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[æœøßðđþłı]/g, letter => PLAIN[letter]).normalize('NFC');

/** A name has at least one letter. Without one, the field counts as empty. */
export const isName = text => /\p{L}/u.test(bare(text));

/** A guess the way it is shown back: nothing stray around it, and capitals if it was typed without any. */
export function written(text) {
  const name = text.replace(/\p{Default_Ignorable_Code_Point}/gu, '').normalize('NFC').replace(/\s+/g, ' ')
    .replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{M}\p{N}]+$/gu, '');
  return name === name.toLowerCase() ? name.replace(/(^|[ -])\p{L}/gu, start => start.toUpperCase()) : name;
}
