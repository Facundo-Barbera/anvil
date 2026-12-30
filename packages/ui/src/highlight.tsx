import type { ReactNode } from "react";

const KEYWORDS: Record<string, string> = {
  js: "as async await break case catch class const continue default delete do else export extends false finally for from function if implements import in instanceof interface let new null of return satisfies static switch this throw true try type typeof undefined var void while yield",
  py: "and as assert async await break class continue def del elif else except False finally for from global if import in is lambda None nonlocal not or pass raise return True try while with yield",
  sh: "case do done elif else esac export fi for function if in local return set then until while",
  sql: "add all alter and as asc begin between by case check column constraint create default delete desc distinct drop else end exists false foreign from function group having if in index insert into is join key left like limit not null on or order primary references returns select set table then true union unique update using values view when where with",
  yaml: "false null true",
};

const NAMES: Record<string, keyof typeof KEYWORDS> = {
  bash: "sh", javascript: "js", js: "js", json: "js", jsx: "js", py: "py", python: "py", sh: "sh", shell: "sh", sql: "sql", ts: "js", tsx: "js", typescript: "js", yaml: "yaml", yml: "yaml", zsh: "sh",
};

const COMMENTS: Record<string, string> = { js: "//.*|/\\*[^]*?\\*/", py: "#.*", sh: "(?<=^|\\s)#.*", sql: "--.*", yaml: "(?<=^|\\s)#.*" };

// Marks comments, texts and keywords, which is what BiXKU has colors for. A language it does not know stays plain.
export function highlight(code: string, language: string): ReactNode {
  const name = NAMES[language.toLowerCase()];
  if (!name) return code;
  const words = KEYWORDS[name].split(" ").join("|");
  const pattern = new RegExp(
    `(?<comment>${COMMENTS[name]})|(?<text>"(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`(?:\\\\.|[^\`\\\\])*\`)|(?<word>(?<![\\w$.-])(?:${words})(?![\\w$-]))`,
    name === "sql" ? "gim" : "gm",
  );
  const pieces: ReactNode[] = [];
  let from = 0;
  for (const match of code.matchAll(pattern)) {
    const { comment, text } = match.groups!;
    pieces.push(
      code.slice(from, match.index),
      <span key={match.index} className={comment ? "text-muted-foreground" : text ? "text-(--color-key)" : "text-(--color-kw)"}>
        {match[0]}
      </span>,
    );
    from = match.index + match[0].length;
  }
  return [...pieces, code.slice(from)];
}
