"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Choice } from "@anvil/ui/choice";
import { ChevronLeft, ChevronRight, Database, Info, LayoutGrid, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { names } from "@/app/(app)/plans/mockups/flow";
import { entries, GALLERY, proposals, readings, research } from "./gallery";

const tab = "relative inline-flex min-h-8 items-center gap-1.5 rounded-md px-2.5 text-sm whitespace-nowrap text-muted-foreground no-underline hover:bg-muted hover:text-foreground aria-[current]:font-strong aria-[current]:text-foreground aria-[current]:after:absolute aria-[current]:after:inset-x-2.5 aria-[current]:after:-bottom-1.5 aria-[current]:after:border-b-2 aria-[current]:after:border-foreground";

const isText = (target: EventTarget | null) => target instanceof HTMLElement && (target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName));

type SwitcherProps = {
  // Whose work a proposal shows. The other pages do not have that choice.
  data?: { recorded: boolean; asked: boolean };
  // It stands in a page of anvil, and not at the edge of the screen.
  inPage?: boolean;
};

// One bar over every mockup, so that one is compared with the next without an address. [ and ] go back and forth.
export function Switcher({ data, inPage }: SwitcherProps) {
  const router = useRouter();
  const slug = (usePathname() ?? "").slice(GALLERY.length + 1);
  const proposal = proposals.find((one) => one.slug === slug);
  const [why, setWhy] = useState(slug === "arch-hybrid");
  const index = entries.findIndex((entry) => entry.slug === slug);
  // What was chosen stays chosen from one proposal to the next.
  const to = (next: string) => `${GALLERY}/${next}${data?.asked && proposals.some((one) => one.slug === next) ? `?data=${data.recorded ? "recorded" : "mine"}` : ""}`;
  const [before, after] = [entries[index - 1], entries[index + 1]];
  const [back, forth] = [before && to(before.slug), after && to(after.slug)];

  useEffect(() => {
    const go = (event: KeyboardEvent) => {
      if (isText(event.target) || event.metaKey || event.ctrlKey || event.altKey) return;
      const href = event.key === "[" ? back : event.key === "]" ? forth : undefined;
      if (href) router.push(href);
    };
    addEventListener("keydown", go);
    return () => removeEventListener("keydown", go);
  }, [back, forth, router]);

  const step = (href: string | undefined, label: string, Icon: typeof ChevronLeft) =>
    href ? <Button variant="ghost" aria-label={label} title={label} className="touch:min-w-11" render={<Link href={href} prefetch={false} />}><Icon aria-hidden /></Button>
    : <Button variant="ghost" aria-label={label} disabled className="touch:min-w-11"><Icon aria-hidden /></Button>;
  const numbered = (at: number, name: string) => `${at + 1} ${name}`;

  return (
    <div className={names("@container/bar z-30 shrink-0 bg-background", inPage ? "sticky top-2 rounded-lg shadow-floating" : "border-b pt-[env(safe-area-inset-top)]")}>
      <nav aria-label="Mockups" className="flex items-center gap-1 px-2 py-1.5">
        <Link href={GALLERY} prefetch={false} aria-label="Gallery" aria-current={slug === "" ? "page" : undefined} className={names(tab, "touch:min-h-11 touch:min-w-11 touch:justify-center")}>
          <LayoutGrid aria-hidden className="size-4" />
          <span className="@max-3xl/bar:hidden">Gallery</span>
        </Link>
        <div className="flex min-w-0 items-center gap-0.5 @max-6xl/bar:hidden">
          <span aria-hidden className="mx-1 h-5 border-l" />
          <Link href={to(research.slug)} prefetch={false} aria-current={slug === research.slug ? "page" : undefined} className={tab}>{research.name}</Link>
          {proposals.map(({ slug: own, name }, at) => <Link key={own} href={to(own)} prefetch={false} aria-current={slug === own ? "page" : undefined} className={tab}><span className="text-muted-foreground">{at + 1}</span>{name}</Link>)}
          <span aria-hidden className="mx-1 h-5 border-l" />
          <Choice label="Ways to read a flow" value={slug} onChange={(next) => router.push(to(next))} trigger={<span>{readings.find((one) => one.slug === slug)?.name ?? "Flow views"}</span>} options={readings.map(({ slug: value, name }) => ({ value, label: name }))} />
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-center @6xl/bar:hidden">
          {step(back, `Before: ${before?.name ?? "nothing"}`, ChevronLeft)}
          <Choice
            label="Mockup" value={slug} onChange={(next) => router.push(to(next))} className="text-foreground"
            trigger={<span className="truncate">{proposal ? numbered(proposals.indexOf(proposal), proposal.name) : (entries[index]?.name ?? "Choose a mockup")}</span>}
            options={entries.map(({ slug: value, name }) => ({ value, label: name, note: proposals.some((one) => one.slug === value) ? "Architecture" : value === research.slug ? "" : "Flow view" }))}
          />
          {step(forth, `Next: ${after?.name ?? "nothing"}`, ChevronRight)}
        </div>
        <div className="ml-auto flex items-center gap-0.5">
          {proposal && (
            <Button variant="ghost" aria-label="Why this one" aria-expanded={why} onClick={() => setWhy(!why)} className="touch:min-w-11">
              <Info aria-hidden /><span className="@max-3xl/bar:hidden">Why</span>
            </Button>
          )}
          {data && (
            <Choice
              label="Data" value={data.recorded ? "recorded" : "mine"} onChange={(next) => router.push(`${GALLERY}/${slug}?data=${next}`)}
              trigger={<><Database aria-hidden /><span className="@max-3xl/bar:hidden">{data.recorded ? "Every state" : "My work"}</span></>}
              options={[{ value: "mine", label: "My work", note: "live" }, { value: "recorded", label: "Every state", note: "recorded" }]}
            />
          )}
          {!inPage && <Button variant="ghost" aria-label="Back to Plans" title="Back to Plans" className="touch:min-w-11 @max-3xl/bar:hidden" render={<Link href="/plans" prefetch={false} />}><X aria-hidden /></Button>}
        </div>
      </nav>
      {proposal && why && <p className="border-t px-4 py-2 text-xs text-muted-foreground"><strong className="text-foreground">{proposal.title}.</strong> {proposal.why}</p>}
      {data?.recorded && !data.asked && <p className="border-t px-4 py-2 text-xs text-muted-foreground">Nothing of yours goes on right now, so this is real work of the test account, recorded. <Link href={`${GALLERY}/${slug}?data=mine`} prefetch={false}>Show mine</Link></p>}
    </div>
  );
}
