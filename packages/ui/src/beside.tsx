import { X } from "lucide-react";
import type { ReactNode } from "react";
import { Button } from "./components/ui/button";
import { cn } from "./lib/utils";

type BesideProps = {
  label: string;
  open: boolean;
  // Where they fit side by side, the details can also be open by themselves.
  openBeside: boolean;
  onClose: () => void;
  aside?: ReactNode;
  children: ReactNode;
};

// Something with its details next to it. Where they do not fit side by side the details are a sheet at the bottom, over
// the end of the page, and what is behind it can still be scrolled and pressed. While they are closed it has the whole width.
export function Beside({ label, open, openBeside, onClose, aside, children }: BesideProps) {
  return (
    <div onKeyDown={(event) => event.key === "Escape" && onClose()} className={cn(aside && openBeside && "xl:grid xl:grid-cols-[minmax(0,1fr)_24rem] xl:items-start xl:gap-8")}>
      <div className="grid gap-6 *:min-w-0">{children}</div>
      {aside && (
        <section
          aria-label={label}
          className={cn(
            "sticky grid gap-4 overflow-y-auto overscroll-contain rounded-lg bg-card p-4 text-sm shadow-raised *:min-w-0 xl:top-4 xl:max-h-[calc(100cqh-2rem)]",
            "max-xl:bottom-0 max-xl:z-20 max-xl:mt-6 phone:-mx-4 phone:-mb-[calc(--spacing(8)+var(--safe-bottom))] desk:max-xl:-mb-16 max-xl:max-h-[60cqh] max-xl:rounded-b-none max-xl:pb-[max(--spacing(4),var(--safe-bottom))] max-xl:shadow-floating",
            !open && "max-xl:hidden",
            !openBeside && "xl:hidden",
          )}
        >
          <Button variant="ghost" aria-label="Close the details" onClick={onClose} className="sticky top-0 z-10 -mb-12 justify-self-end bg-card touch:min-w-11">
            <X aria-hidden />
          </Button>
          {aside}
        </section>
      )}
    </div>
  );
}
