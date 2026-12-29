const emoji = /[\p{Extended_Pictographic}\p{Regional_Indicator}\uFE0F\u20E3]/gu;
const plainSymbols = /[\u00A9\u00AE\u2122\u2139\u2194-\u2199\u21A9\u21AA]/;

export const findEmoji = (value: string) => value.match(emoji)?.find((char) => !plainSymbols.test(char));

export const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

export const endSentence = (value: string) => (/[.!?]$/.test(value) ? value : `${value}.`);

export const round = (value: number) => Math.round(value * 10) / 10;

const charWidth = (char: string) => {
  if (char.codePointAt(0)! >= 0x2e80) return 1.05;
  if (/[iljI.,:;'|!]/.test(char)) return 0.32;
  if (/[ftr()[\]\- /]/.test(char)) return 0.4;
  if (/[mwMW@%]/.test(char)) return 0.96;
  if (/\p{Lu}/u.test(char)) return 0.74;
  return 0.61;
};

export const textWidth = (value: string, size: number) =>
  [...value].reduce((total, char) => total + charWidth(char), 0) * size;

const breakWord = (word: string, max: number, size: number) => {
  const parts: string[] = [];
  let part = "";
  for (const char of word) {
    if (part && textWidth(part + char, size) > max) {
      parts.push(part);
      part = "";
    }
    part += char;
  }
  return [...parts, part];
};

export const wrap = (value: string, max: number, size: number) => {
  const lines: string[] = [];
  let line = "";
  for (const word of value.split(/\s+/).flatMap((item) => breakWord(item, max, size))) {
    const next = line ? `${line} ${word}` : word;
    if (line && textWidth(next, size) > max) {
      lines.push(line);
      line = word;
    } else {
      line = next;
    }
  }
  return [...lines, line];
};
