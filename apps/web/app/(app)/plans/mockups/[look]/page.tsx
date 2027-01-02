import { Button } from "@anvil/ui/components/ui/button";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { getRun } from "@/lib/recipes/view";
import { requireAccess } from "@/lib/session";
import { asOf, type Flow } from "../flow";
import { examples, isExample, isLook, looks } from "../looks";
import { Screen } from "../screen";
import snapshots from "../snapshots.json";

export const metadata: Metadata = { title: "Mockups - anvil" };

const now = () => Date.now();

const Choice = ({ href, on, children }: { href: string; on: boolean; children: ReactNode }) => (
  <Button variant={on ? "default" : "secondary"} render={<Link href={href} scroll={false} prefetch={false} aria-current={on ? "true" : undefined} />}>{children}</Button>
);

const Choices = ({ label, children }: { label: string; children: ReactNode }) => (
  <nav aria-label={label} className="flex flex-wrap items-center gap-1">
    <span className="w-20 text-sm text-muted-foreground">{label}</span>
    {children}
  </nav>
);

// One way to read a long flow. `run` is the id of a flow of the person, in place of the examples.
export default async function Mockup({ params, searchParams }: PageProps<"/plans/mockups/[look]">) {
  const owner = await requireAccess("passkey");
  const { look } = await params;
  const asked = await searchParams;
  if (!isLook(look)) notFound();
  const run = typeof asked.run === "string" ? await getRun(owner, asked.run) : undefined;
  if (run === null) notFound();
  const name = isExample(String(asked.flow)) ? (String(asked.flow) as keyof typeof examples) : "long";
  const { moments } = examples[name];
  const moment = Object.entries(moments).find(([label]) => label === asked.at);
  const flow = run ? { ...run, steps: run.steps.map((step) => ({ ...step, cameBack: Boolean(step.sentBack) })) } : (snapshots[name] as Flow);
  const at = moment ? Date.parse(moment[1]) : now();
  const address = (to: { look?: string; flow?: string; at?: string }) => {
    const query = new URLSearchParams(run ? { run: run.id } : { flow: to.flow ?? name, ...(to.at && { at: to.at }) });
    return `/plans/mockups/${to.look ?? look}?${query}`;
  };
  return (
    <>
      <PageHeader
        title={flow.flow}
        back={
          <Link href="/plans/mockups" className="target inline-flex items-center gap-2 text-sm">
            <ArrowLeft aria-hidden className="size-4" />
            Compare the mockups
          </Link>
        }
      />
      <div className="grid gap-2">
        <Choices label="Mockup">
          {Object.entries(looks).map(([key, { title }]) => <Choice key={key} href={address({ look: key, at: moment?.[0] })} on={key === look}>{title}</Choice>)}
        </Choices>
        {!run && (
          <>
            <Choices label="Flow">
              {Object.entries(examples).map(([key, { title }]) => <Choice key={key} href={address({ flow: key })} on={key === name}>{title}</Choice>)}
            </Choices>
            <Choices label="Seen at">
              {Object.keys(moments).map((label) => <Choice key={label} href={address({ at: label })} on={label === moment?.[0]}>{label}</Choice>)}
              <Choice href={address({})} on={!moment}>The end</Choice>
            </Choices>
          </>
        )}
      </div>
      <Screen key={`${look} ${name} ${at}`} look={look} flow={moment ? asOf(flow, at) : flow} now={at} />
    </>
  );
}
