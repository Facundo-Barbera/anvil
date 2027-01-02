import { Button } from "@anvil/ui/components/ui/button";
import { ArrowRight, BookOpen } from "lucide-react";
import Link from "next/link";
import { GALLERY, proposals, readings, research } from "./gallery";
import { Sketch } from "./sketch";

// The first part of the gallery: where to begin, and the four proposals.
export function Hub() {
  return (
    <>
      <p className="max-w-[72ch]">
        Four ways to build anvil so that one look says what works, what waits for you, what broke and what is done. Each one draws its own screen with your real
        threads, plans and flows, and nothing you press in them changes anything in anvil. The keys <kbd>[</kbd> and <kbd>]</kbd> go from one to the next.
      </p>
      <section className="grid gap-3 *:min-w-0">
        <h2>Architecture</h2>
        <ul className="grid gap-4 sm:grid-cols-2">
          {proposals.map(({ slug, title, words, why }, index) => {
            const best = slug === "arch-hybrid";
            return (
              <li key={slug} className={`grid content-start gap-3 rounded-lg bg-card p-4 shadow-raised *:min-w-0 ${best ? "outline-2 outline-foreground" : ""}`}>
                <Sketch of={slug} />
                <h3 className="flex flex-wrap items-baseline gap-2"><span className="text-muted-foreground">{index + 1}</span>{title}</h3>
                <p className="text-sm">{words}</p>
                <p className="text-sm text-muted-foreground">{why}</p>
                <p className="mt-auto flex flex-wrap gap-2 pt-1">
                  <Button variant={best ? "default" : "secondary"} render={<Link href={`${GALLERY}/${slug}`} prefetch={false} />}>Open it<ArrowRight aria-hidden /></Button>
                  <Button variant="ghost" render={<Link href={`${GALLERY}/${slug}?data=recorded`} prefetch={false} />}>With every state</Button>
                </p>
              </li>
            );
          })}
        </ul>
      </section>
      <Link href={`${GALLERY}/${research.slug}`} prefetch={false} className="flex items-center gap-4 rounded-lg bg-card p-4 text-foreground no-underline shadow-raised hover:bg-(--card-hover)">
        <BookOpen aria-hidden className="size-5 shrink-0" />
        <span className="grid flex-1 gap-0.5"><span className="font-strong">The research behind them</span><span className="text-sm text-muted-foreground">{research.words}, and what anvil takes and leaves</span></span>
        <ArrowRight aria-hidden className="size-4 shrink-0" />
      </Link>
      <nav aria-label="Ways to read a flow" className="grid gap-3">
        <h2>Ways to read one long flow</h2>
        <ul className="flex flex-wrap gap-2">
          {readings.map(({ slug, name, words }) => <li key={slug}><Button variant="secondary" render={<Link href={`${GALLERY}/${slug}`} prefetch={false} title={words} />}>{name}</Button></li>)}
        </ul>
      </nav>
    </>
  );
}
