import { shortestHidden } from "@anvil/protocol";

const HIDDEN = "[redacted]";

// Postgres refuses NUL and half characters in JSON.
export const storable = (text: string) => Buffer.from(text.replaceAll("\0", "")).toString();

// A pattern for all of a long value is more than the engine takes, so it is looked for in pieces of this many characters.
const PIECE = 400;

const escaped = (char: string) => char.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

const hex = (code: number, digits: number) =>
  code.toString(16).padStart(digits, "0").replace(/[a-f]/g, (letter) => `[${letter}${letter.toUpperCase()}]`);

// One character as text has it, and as a URL or JSON writes it, also JSON within JSON. An indented line is the same line.
function formsOf(char: string) {
  if (/[A-Za-z0-9]/.test(char)) return char;
  const url = [...Buffer.from(char)].map((byte) => `%${hex(byte, 2)}`).join("");
  const unicode = char.split("").map((unit) => `\\\\+u${hex(unit.charCodeAt(0), 4)}`).join("");
  if (char === "\n") return `(?:(?:\\r?\\n|${url}|\\\\+n)[ \\t]*)`;
  const forms = [escaped(char), url, unicode];
  if (char === " ") forms.push("\\+");
  if (char === "\t") forms.push("\\\\+t");
  if ('"\\/'.includes(char)) forms.push(`\\\\+${escaped(char)}`);
  return `(?:${forms.join("|")})`;
}

// What the base64 of a longer text has where the value is, for each of the three places it can start at. Its first and
// last characters can also depend on what is around it.
function inBase64(value: string) {
  const bytes = Buffer.from(value);
  return [0, 2, 3].map((before, offset) => {
    const end = Math.floor(((offset + bytes.length) * 8) / 6);
    const known = Buffer.concat([Buffer.alloc(offset), bytes]).toString("base64").slice(before, end);
    return { before, known, after: (offset + bytes.length) % 3 ? 1 : 0 };
  });
}

// None is so short that it is part of normal text.
function piecesOf(chars: string[], between = "") {
  const count = Math.max(1, Math.floor(chars.length / PIECE));
  return Array.from({ length: count }, (_, at) => chars.slice(at * PIECE, at === count - 1 ? undefined : (at + 1) * PIECE).join(between));
}

const BASE64 = "[A-Za-z0-9+/_-]";
const inBase64Forms: Record<string, string> = { "+": "[+-]", "/": "[/_]" };

function base64Forms(value: string) {
  return inBase64(value).flatMap(({ before, known, after }) => {
    // The command base64 breaks its lines, and JSON writes the break as \n.
    const forms = piecesOf([...known].map((char) => inBase64Forms[char] ?? char), "(?:\\r?\\n|\\\\n)?");
    if (after) forms.push(`${forms.pop()}(?:${BASE64}={0,2})?`);
    // A pattern that begins with any letter is several times slower, so what comes before is added to what was found.
    return forms.map((form, at) => ({ form, before: at === 0 ? before : 0 }));
  });
}

const textForms = (value: string) => piecesOf([...value].map(formsOf)).map((form) => ({ form, before: 0 }));

const longEnough = (values: string[]) =>
  [...new Set(values.map((value) => value.replaceAll("\r\n", "\n").trim()))].filter((value) => value.length >= shortestHidden);

// V8 only interprets a pattern the first time, which takes far longer.
function compiled(form: string, flags?: string) {
  const pattern = new RegExp(form, flags);
  pattern.test(" ".repeat(form.length));
  return pattern;
}

// Whether a text has one of the values, or a long piece of it. A line of a value that has several can be normal text elsewhere, such
// as the first line of a key. Null without a value to look for.
export function finder(values: string[]) {
  const whole = longEnough(values).flatMap((value) => [...textForms(value), ...base64Forms(value)]).map(({ form }) => compiled(form));
  return whole.length ? (text: string) => whole.some((form) => form.test(text)) : null;
}

export function redactor(secrets: string[]) {
  const values = longEnough(secrets);
  const pieces = longEnough(values.flatMap((value) => [value, ...value.split("\n")]));
  const hidden = [...pieces.flatMap(textForms), ...values.flatMap(base64Forms), { form: "sk-ant-[\\w-]{8,}", before: 0 }].map(
    ({ form, before }) => ({ pattern: compiled(form, "g"), before }),
  );
  const clean = (text: string) => {
    const found: { from: number; to: number }[] = [];
    for (const { pattern, before } of hidden) {
      pattern.lastIndex = 0;
      for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        const from = match.index - (new RegExp(`${BASE64}{0,${before}}$`).exec(text.slice(Math.max(0, match.index - before), match.index))?.[0].length ?? 0);
        found.push({ from, to: pattern.lastIndex });
        // The next one can begin inside this one, when a value repeats itself.
        pattern.lastIndex = match.index + 1;
      }
    }
    let cleaned = "";
    let done = 0;
    for (const { from, to } of found.sort((a, b) => a.from - b.from)) {
      if (from > done || !cleaned) cleaned += text.slice(done, from) + HIDDEN;
      done = Math.max(done, to);
    }
    return cleaned + text.slice(done);
  };

  const written = [...new Set([
    ...pieces.flatMap((piece) => [piece, encodeURIComponent(piece), JSON.stringify(piece).slice(1, -1)]),
    ...values.flatMap((value) => inBase64(value).map(({ known }) => known)),
  ])];

  return {
    clean,
    // A text that still grows, without an end that could be the start of a value.
    cleanStart(text: string) {
      let end = text.length;
      for (const form of written) {
        for (let from = Math.max(0, text.length - form.length + 1); from < end; from++) {
          if (text[from] === form[0] && form.startsWith(text.slice(from))) end = from;
        }
      }
      return clean(text.slice(0, end));
    },
    // Every text in a value of JSON.
    cleanAll<T>(value: T): T {
      const each = (item: unknown): unknown => {
        if (typeof item === "string") return clean(item);
        if (typeof item === "number") return clean(String(item)) === String(item) ? item : HIDDEN;
        if (Array.isArray(item)) return item.map(each);
        if (item === null || typeof item !== "object") return item;
        return Object.fromEntries(Object.entries(item).map(([name, inner]) => [clean(name), each(inner)]));
      };
      return each(value) as T;
    },
  };
}

export type Redactor = ReturnType<typeof redactor>;
