import { cn } from "./lib/utils";
import { SideScroll } from "./side-scroll";

const looks: Record<string, string> = { "+": "bg-accent font-medium", "-": "text-muted-foreground", "@": "text-muted-foreground" };

// The lines of a patch as Git writes them. The sign at the start says what happened to a line, so no color has to.
export function PatchView({ label, patch }: { label: string; patch: string }) {
  return (
    <div className="rounded-lg bg-muted">
      <SideScroll label={label} cueClassName="px-4">
        <pre className="w-max min-w-full py-2 text-xs">
          {patch.split("\n").map((line, index) => (
            <span key={index} className={cn("block min-h-4 px-4", looks[line[0]])}>
              {line}
            </span>
          ))}
        </pre>
      </SideScroll>
    </div>
  );
}
