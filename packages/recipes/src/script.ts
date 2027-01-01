// Reads the text of a script without running it, to say when it is saved what a run would only find out later. It
// follows the functions a job names, and not what it makes up while it runs: that is checked when it happens.

type Text = { at: number; value: string };

// A slash after one of these starts a regular expression, and after anything else it divides.
const BEFORE_REGEX = /(?:^|[(,=:[!&|?{};+\-*%~^<>]|\b(?:return|typeof|case|in|of|do|else|void))$/;

// The code with spaces for its comments and texts, the texts it had, and how deep in brackets each character is.
function scan(source: string) {
  const plain = source.split("");
  const depths: number[] = [];
  const texts: Text[] = [];
  // For each open template, how deep its code in ${ } is.
  const templates: number[] = [];
  let depth = 0;
  let at = 0;
  const blank = (to: number) => {
    for (const end = Math.min(to, source.length); at < end; at++) {
      depths[at] = depth;
      if (plain[at] !== "\n") plain[at] = " ";
    }
  };
  const endOf = (from: number, ends: (index: number) => boolean) => {
    let index = from;
    while (index < source.length && !ends(index)) index += source[index] === "\\" ? 2 : 1;
    return index;
  };
  // From the start or the middle of a template to its end, or to the next code in it.
  const template = (from: number) => {
    const end = endOf(from, (index) => source[index] === "`" || source.startsWith("${", index));
    texts.push({ at, value: source.slice(from, end) });
    const goesOn = source[end] === "$";
    blank(end + (goesOn ? 2 : 1));
    if (goesOn) templates.push((depth += 1));
  };
  while (at < source.length) {
    const char = source[at]!;
    if (source.startsWith("//", at)) blank(endOf(at, (index) => source[index] === "\n"));
    else if (source.startsWith("/*", at)) blank(source.indexOf("*/", at) + 2);
    else if (char === '"' || char === "'") {
      const end = endOf(at + 1, (index) => source[index] === char);
      texts.push({ at, value: source.slice(at + 1, end) });
      blank(end + 1);
    } else if (char === "`") template(at + 1);
    else if (char === "}" && templates.at(-1) === depth) {
      templates.pop();
      depth -= 1;
      template(at + 1);
    } else if (char === "/" && BEFORE_REGEX.test(plain.slice(Math.max(0, at - 200), at).join("").trimEnd())) {
      let inSet = false;
      blank(
        endOf(at + 1, (index) => {
          if (source[index] === "[") inSet = true;
          if (source[index] === "]") inSet = false;
          return source[index] === "/" && !inSet;
        }) + 1,
      );
    } else {
      if ("([{".includes(char)) depth += 1;
      if (")]}".includes(char)) depth -= 1;
      depths[at] = depth;
      at += 1;
    }
  }
  return { plain: plain.join(""), texts, depths };
}

type Part = { plain: string; texts: Text[] };

// A step can have the name of a change without being one.
const partOf = ({ plain, texts }: Pick<ReturnType<typeof scan>, "plain" | "texts">, from = 0, to = plain.length): Part => ({
  plain: plain.slice(from, to),
  texts: texts.filter(({ at }) => at >= from && at < to && !/\b(?:step|thread|wait)\s*\(\s*$/.test(plain.slice(0, at))).map(({ at, value }) => ({ at: at - from, value })),
});

const DECLARED = /\b(?:function\s*\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)|\bexport\s+default\b/g;

// The code of everything a module declares outside of any function, by its name.
function declaredIn(source: string) {
  const scanned = scan(source);
  const starts = [...scanned.plain.matchAll(DECLARED)].filter(({ index }) => scanned.depths[index] === 0);
  return new Map(starts.flatMap(({ index, 1: name }, place) => (name ? [[name, partOf(scanned, index, starts[place + 1]?.index)] as const] : [])));
}

const names = (plain: string) => [...plain.matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map(([name]) => name);

// A part with every declared one it names, and the ones those name.
function reached(first: Part, declared: Map<string, Part>) {
  const parts = new Set([first]);
  // A set also goes through what is added to it meanwhile.
  for (const { plain } of parts) for (const name of names(plain)) if (declared.has(name)) parts.add(declared.get(name)!);
  return [...parts];
}

const IMPORT = /\bimport\s*(?:([\w$]+)\s*,?\s*)?(?:\{([^}]*)\}|\*\s*as\s+([\w$]+))?\s*from\s*["']anvil["']/g;

// What the script calls each helper it imports or takes out of all of them, and what it calls all of them together.
function importedBy(source: string) {
  const single = new Map<string, string>();
  const whole = new Set<string>();
  const add = (list: string, as: RegExp) => {
    for (const entry of list.split(",")) {
      const [helper, called = helper] = entry.trim().split(as);
      if (helper && called) single.set(called, helper);
    }
  };
  for (const [, main, list = "", all] of source.matchAll(IMPORT)) {
    add(list, /\s+as\s+/);
    for (const name of [main, all]) if (name) whole.add(name);
  }
  for (const [, list = "", from = ""] of scan(source).plain.matchAll(/\{([^{}]*)\}\s*=\s*([\w$]+)(?![\w$]|\s*[.?[(])/g)) if (whole.has(from)) add(list, /\s*:\s*/);
  return { single, whole };
}

// anvil.openPr, anvil?.openPr and anvil["openPr"], whose text is only spaces in the plain code.
const MEMBER = /(?<![\w$]|(?<!\.\.)\.)([\w$]+)\s*(?:\??\.\s*([\w$]+)|(?:\?\.\s*)?\[(\s*)\])/g;

function helpersIn({ plain, texts }: Part, { single, whole }: ReturnType<typeof importedBy>) {
  const members = [...plain.matchAll(MEMBER)].flatMap(({ index, 0: { length }, 1: from = "", 2: name }) => {
    if (!whole.has(from)) return [];
    return name ?? texts.filter(({ at }) => at > index && at < index + length).map(({ value }) => value);
  });
  return [...names(plain).flatMap((name) => single.get(name) ?? []), ...members];
}

export function readScript(source: string, helpers: string) {
  const own = declaredIn(source);
  const ofAnvil = declaredIn(helpers);
  const imported = importedBy(source);
  return {
    // What the code of a job does: whether it starts a thread, and every text it has as a whole, with the helper it comes from.
    of(code: string) {
      const parts = reached(partOf(scan(code)), own);
      const called = new Set(parts.flatMap((part) => helpersIn(part, imported)));
      return {
        startsThread: parts.some(({ plain }) => /\bthread\s*\(/.test(plain)),
        texts: [
          ...parts.flatMap(({ texts }) => texts).map(({ value }) => ({ text: value, by: value })),
          ...[...called].flatMap((helper) => {
            const part = ofAnvil.get(helper);
            return part ? reached(part, ofAnvil).flatMap(({ texts }) => texts.map(({ value }) => ({ text: value, by: helper }))) : [];
          }),
        ],
      };
    },
  };
}
