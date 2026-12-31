import type { ViewerFile } from "@anvil/ui/viewer";

type Named = { name: string; type: string };
type Kind = ViewerFile["kind"];

const TEXT =
  "bash c cc cfg conf cpp cs css csv diff env go graphql h hpp ini java js json jsonc jsonl jsx kt lock log lua mjs cjs mts cts ndjson patch php pl properties py r rb rs scss sh sql svelte swift tf toml ts tsv tsx txt vtt srt vue xml yaml yml zsh";

// What a file is called says more than its type: a worker does not know the type of most code, and a browser takes a .ts
// file for a video.
const BY_ENDING: Record<string, Kind> = {
  ...Object.fromEntries(TEXT.split(" ").map((ending) => [ending, "text"])),
  avif: "image", gif: "image", jpeg: "image", jpg: "image", png: "image", svg: "image", webp: "image",
  htm: "html", html: "html",
  markdown: "markdown", md: "markdown",
  m4v: "video", mov: "video", mp4: "video", webm: "video",
  pdf: "pdf",
};

const BY_TYPE: [RegExp, Kind][] = [
  [/^image\/(avif|gif|jpeg|png|svg\+xml|webp)$/, "image"],
  [/^video\//, "video"],
  [/^application\/pdf$/, "pdf"],
  [/^text\/html$/, "html"],
  [/^text\/markdown$/, "markdown"],
  [/^text\/|^application\/(.+\+)?(json|xml|yaml|javascript)$/, "text"],
];

export function kindOf({ name, type }: Named): Kind {
  const ending = /\.(\w+)$/.exec(name)?.[1].toLowerCase() ?? "";
  const plain = type.split(";")[0].trim().toLowerCase();
  return (Object.hasOwn(BY_ENDING, ending) && BY_ENDING[ending]) || BY_TYPE.find(([types]) => types.test(plain))?.[1] || "other";
}

const TYPES: Partial<Record<Kind, string>> = {
  html: "text/html; charset=utf-8",
  markdown: "text/plain; charset=utf-8",
  pdf: "application/pdf",
  text: "text/plain; charset=utf-8",
};

// How S3 answers for a file: shown by the browser where it can, or saved.
export function answeredAs(file: Named, saved: boolean) {
  const kind = kindOf(file);
  return {
    "response-content-type": TYPES[kind] ?? file.type,
    "response-content-disposition": `${saved || kind === "other" ? "attachment" : "inline"}; filename*=UTF-8''${encodeURIComponent(file.name.split("/").at(-1)!)}`,
  };
}
