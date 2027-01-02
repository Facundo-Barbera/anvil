import { Button } from "@anvil/ui/components/ui/button";
import { DataTable } from "@anvil/ui/data-table";
import { ArrowRight, Ban, Check } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { requireAccess } from "@/lib/session";
import { GALLERY, proposals } from "../gallery";
import { toneNames } from "../items";
import { Switcher } from "../switcher";
import { products, rules, words } from "./products";

export const metadata: Metadata = { title: "Architecture research - anvil" };

const None = () => <span className="text-muted-foreground">None named</span>;
const parts = [["rules", "What anvil takes"], ["words", "Words for a state"], ["products", "Product by product"], ["proposals", "Where it went"]] as const;

export default async function Research() {
  await requireAccess("passkey");
  return (
    <>
      <Switcher />
      <div className="min-h-0 flex-1 overflow-y-auto scroll-smooth">
        <div className="mx-auto grid max-w-360 gap-8 px-4 pt-8 pb-24 *:min-w-0 desk:grid-cols-[13rem_minmax(0,1fr)] desk:gap-12 desk:px-8">
          <nav aria-label="On this page" className="desk:sticky desk:top-8 desk:self-start phone:hidden">
            <ul className="grid gap-1 text-sm">
              {parts.map(([id, name]) => <li key={id}><a href={`#${id}`} className="block py-1 font-medium text-foreground no-underline hover:underline">{name}</a></li>)}
              {products.map(({ id, name }) => <li key={id}><a href={`#${id}`} className="block py-0.5 pl-3 text-muted-foreground no-underline hover:text-foreground">{name}</a></li>)}
            </ul>
          </nav>
          <div className="grid gap-12 *:min-w-0">
            <header className="grid max-w-[76ch] gap-3">
              <h1 className="text-lg text-balance">How eleven products keep a list calm and a state clear</h1>
              <p>
                They solve the same three things: a sidebar that stays readable with hundreds of entries, a state that needs no reading, and a piece of work that
                changes its form while it goes on. The best ones agree on one idea: <strong>an entry that has nothing to say says nothing</strong>. Most of them still
                tell states apart by color, which anvil cannot do.
              </p>
            </header>

            <section id="rules" className="grid scroll-mt-8 gap-4">
              <h2>What anvil takes: six rules that all four proposals follow</h2>
              <ol className="grid gap-px overflow-clip rounded-lg bg-border shadow-raised sm:grid-cols-2 xl:grid-cols-3">
                {rules.map(({ rule, why, from }, index) => (
                  <li key={rule} className="grid content-start gap-1 bg-card p-4">
                    <h3 className="flex gap-2"><span className="text-muted-foreground">{index + 1}</span>{rule}</h3>
                    <p className="text-sm/5">{why}</p>
                    <p className="text-xs text-muted-foreground">{from}</p>
                  </li>
                ))}
              </ol>
            </section>

            <section id="words" className="grid scroll-mt-8 gap-4 *:min-w-0">
              <h2>The same five states in the words of each product</h2>
              <DataTable
                label="States of each product"
                stacked
                rows={words}
                rowKey={({ name }) => name}
                columns={[
                  { header: "Product", onSmall: "title", cell: ({ name }) => <span className="font-medium">{name}</span> },
                  ...(["you", "working", "blocked", "done", "quiet"] as const).map((tone) => ({ header: toneNames[tone], onSmall: "row" as const, cell: (row: (typeof words)[number]) => row[tone] ?? <None /> })),
                ]}
              />
            </section>

            <section id="products" className="grid scroll-mt-8 gap-4 *:min-w-0">
              <h2>Product by product</h2>
              {products.map(({ id, name, is, calm, state, life, borrow, avoid, sources }) => (
                <article key={id} id={id} className="grid scroll-mt-8 gap-4 rounded-lg bg-card p-4 shadow-raised *:min-w-0">
                  <header className="flex flex-wrap items-baseline gap-x-3"><h3 className="text-heading">{name}</h3><span className="text-sm text-muted-foreground">{is}</span></header>
                  <dl className="grid gap-4 text-sm/5 xl:grid-cols-3">
                    {[["Calm sidebar", calm], ["State at a glance", state], ["Lifecycle", life]].map(([term, text]) => (
                      <div key={term} className="grid content-start gap-1"><dt className="text-xs text-muted-foreground">{term}</dt><dd>{text}</dd></div>
                    ))}
                  </dl>
                  <div className="grid gap-3 text-sm/5 sm:grid-cols-2">
                    <p className="grid grid-cols-[1rem_minmax(0,1fr)] gap-2 rounded-md border-2 border-foreground p-3"><Check aria-hidden className="mt-0.5 size-4" /><span><strong>Borrow.</strong> {borrow}</span></p>
                    <p className="grid grid-cols-[1rem_minmax(0,1fr)] gap-2 rounded-md border border-dashed border-(--line) p-3"><Ban aria-hidden className="mt-0.5 size-4" /><span><strong>Avoid.</strong> {avoid}</span></p>
                  </div>
                  <ul aria-label={`Sources about ${name}`} className="flex flex-wrap gap-x-4 gap-y-1 text-xs">
                    {sources.map(({ label, href }) => <li key={href}><a href={href} target="_blank" rel="noreferrer" className="target">{label}</a></li>)}
                  </ul>
                </article>
              ))}
            </section>

            <section id="proposals" className="grid scroll-mt-8 gap-4">
              <h2>Where it went</h2>
              <ol className="grid gap-4 sm:grid-cols-2">
                {proposals.map(({ slug, title, why }, index) => (
                  <li key={slug} className="grid content-start justify-items-start gap-2 rounded-lg bg-card p-4 shadow-raised">
                    <h3><span className="text-muted-foreground">{index + 1}</span> {title}</h3>
                    <p className="text-sm/5">{why}</p>
                    <Button variant="secondary" className="mt-auto" render={<Link href={`${GALLERY}/${slug}`} prefetch={false} />}>Open it<ArrowRight aria-hidden /></Button>
                  </li>
                ))}
              </ol>
            </section>
            <p className="max-w-[76ch] text-sm text-muted-foreground">
              Read on 2 January 2027 in documentation, changelogs, forums and code, and not by using each product. Where a forum post is the only source, it is one person’s report.
            </p>
          </div>
        </div>
      </div>
    </>
  );
}
