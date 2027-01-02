import { cn } from "./lib/utils";
import { CopyButton } from "./copy-text";
import { highlight } from "./highlight";
import { SideScroll } from "./side-scroll";

// Lines with their numbers, which stay in sight while a wide line is scrolled and are not copied with a selection.
export function NumberedLines({ code, language, className }: { code: string; language: string; className?: string }) {
  return (
    <div className="flex w-max min-w-full py-3">
      <pre aria-hidden className={cn("sticky left-0 bg-card pr-3 pl-4 text-right text-muted-foreground select-none", className)}>
        {code.split("\n").map((_, index) => `${index + 1}\n`)}
      </pre>
      <pre className="pr-4">{highlight(code, language)}</pre>
    </div>
  );
}

type CodeViewProps = { name: string; version: number; source: string; language: string };

// A whole file to read.
export function CodeView({ name, version, source, language }: CodeViewProps) {
  const code = source.replace(/\n$/, "");
  return (
    <figure className="rounded-lg bg-card text-sm shadow-raised">
      <figcaption className="flex min-h-11 items-center justify-between gap-3 border-b px-4 py-1">
        <span className="min-w-0 wrap-anywhere">
          <strong>{name}</strong>, version {version}
        </span>
        <CopyButton label={`the code of ${name}`} value={source} />
      </figcaption>
      <SideScroll label={`Code of ${name}`} cueClassName="px-4">
        <NumberedLines code={code} language={language} />
      </SideScroll>
    </figure>
  );
}
