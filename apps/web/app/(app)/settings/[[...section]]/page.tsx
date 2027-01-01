import { Button } from "@anvil/ui/button";
import { Choice, type Option } from "@anvil/ui/choice";
import { EmptyState } from "@anvil/ui/empty-state";
import { Field, Input } from "@anvil/ui/field";
import { PageHeader } from "@anvil/ui/page-header";
import { ArrowLeft, ArrowRight, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { listAudit } from "@/lib/audit/log";
import { listDelegations } from "@/lib/delegation/delegations";
import { directory } from "@/lib/delegation/sources";
import { environmentsOf } from "@/lib/environments";
import { listActiveWriteGrants } from "@/lib/github/write-grants";
import { requireAccess, type Owner } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { listBots } from "@/lib/tokens/bots";
import { botLabel } from "@/lib/tokens/bot-name";
import { listNamedTokens } from "@/lib/tokens/named";
import { ActionDialog } from "../../action-dialog";
import { AddProject } from "../../add-project";
import { Revalidate } from "../../revalidate";
import { AuditList } from "../../threads/audit-list";
import { addBot, delegate } from "../actions";
import { Approvals } from "../approvals";
import { BotCard } from "../bot-card";
import { AgentAccounts } from "../agent-accounts";
import { Environments } from "../environments";
import { General } from "../general";
import { NamedTokens } from "../named-tokens";
import { Secrets } from "../secrets";
import { SectionList } from "../section-list";
import { sections } from "../sections";
import { Servers } from "../servers";
import { WriteAccess } from "../write-access";

export const metadata: Metadata = { title: "Settings - anvil" };

const now = () => Date.now();

const intro = "flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-muted-foreground";

function AddBot({ primary }: { primary?: boolean }) {
  return (
    <ActionDialog
      trigger="Add bot"
      icon={<Plus aria-hidden />}
      primary={primary}
      title="Add bot"
      description="You can issue its token next."
      action={addBot}
    >
      <Field label="Bot name" note="required">
        <Input name="name" maxLength={60} required />
      </Field>
    </ActionDialog>
  );
}

function NamedField({ label, name, options }: { label: string; name: string; options: Option[] }) {
  return (
    <Field label={label}>
      <Choice label={label} name={name} options={options} />
    </Field>
  );
}

async function BotTokens({ ownerId }: { ownerId: string }) {
  const [bots, tokens] = await Promise.all([listBots(), listNamedTokens(await serverClient(), ownerId)]);
  return bots.length === 0 ? (
    <EmptyState
      title="No bots yet"
      description="A bot starts threads for you from another app. Add one, then give it a token that lasts 90 days."
    >
      <AddBot primary />
    </EmptyState>
  ) : (
    <>
      <div className={intro}>
        <p className="max-w-[72ch]">
          Each bot has one token of its own for every project, valid for 90 days. A new token replaces the old one.
        </p>
        <AddBot />
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        {bots.map((bot) => (
          <BotCard
            key={bot.id}
            bot={bot}
            issued={tokens.filter(({ client_id, state }) => client_id === bot.id && state === "active").length}
          />
        ))}
      </div>
      <NamedTokens tokens={tokens} />
    </>
  );
}

async function Write({ ownerId }: { ownerId: string }) {
  const [bots, projects, grants, environments] = await Promise.all([
    directory.bots(),
    directory.projects(),
    listActiveWriteGrants(),
    environmentsOf(ownerId),
  ]);
  const ready = bots.length > 0 && projects.length > 0;
  const access = ready ? (
    <>
      <div className={intro}>
        <p className="max-w-[72ch]">
          With write access, a bot&apos;s threads can push branches and open pull requests. Turning it on asks for your
          passkey. Turning it off works at once, and blocks the next push of a running thread too. Reading needs no write
          access.
        </p>
        <AddProject />
      </div>
      <WriteAccess bots={bots} projects={projects} grants={grants} />
    </>
  ) : (
    <EmptyState
      title="No bot can write to a repository"
      description="Write access is off for every bot until you turn it on. You need a bot and a project with a repository first."
    >
      {bots.length === 0 && <AddBot />}
      {projects.length === 0 && <AddProject />}
    </EmptyState>
  );
  return (
    <>
      {access}
      <Environments projects={projects} environments={environments} />
    </>
  );
}

async function Approving({ email }: { email: string }) {
  const [bots, projects, delegations] = await Promise.all([directory.bots(), directory.projects(), listDelegations(email)]);
  const ready = bots.length > 0 && projects.length > 0;
  return (
    <>
      {ready && (
        <div className={intro}>
          <p className="max-w-[72ch]">
            The bot that launched a thread can decide its plan for you without anything here. A bot that you name for a
            project has that recorded with its decisions there.
          </p>
          <ActionDialog
            trigger="Let a bot approve"
            icon={<Plus aria-hidden />}
            title="Let a bot approve"
            description="Its approvals are recorded as made on your behalf."
            passkey
            action={delegate}
          >
            <NamedField label="Bot" name="bot" options={bots.map(({ id, name }) => ({ value: id, label: botLabel(name) }))} />
            <NamedField label="Project" name="project" options={projects.map(({ id, name }) => ({ value: id, label: name }))} />
            <Field label="Last day" note="optional">
              <Input type="date" name="until" />
            </Field>
          </ActionDialog>
        </div>
      )}
      {delegations.length > 0 ? (
        <Approvals items={delegations} />
      ) : (
        <EmptyState
          title="Nothing to set up"
          description="The bot that launched a thread can already decide its plan for you. The page of each plan says who decided."
        />
      )}
    </>
  );
}

async function Audit({ owner, before }: { owner: Owner; before: number }) {
  const audit = await listAudit(owner, { before: Number.isSafeInteger(before) && before > 0 ? before : undefined });
  return (
    <>
      {audit.entries.length > 0 ? (
        <>
          <p className="text-sm text-muted-foreground">
            Approvals, access changes and pushes. Entries cannot be edited or removed.
          </p>
          <AuditList entries={audit.entries} linkThreads />
        </>
      ) : (
        <EmptyState
          title="Nothing recorded yet"
          description="Approvals, access changes and pushes are written here and cannot be edited."
        />
      )}
      {audit.next && (
        <Button asChild className="justify-self-start">
          <Link href={`/settings/audit?before=${audit.next}`}>
            Older entries
            <ArrowRight aria-hidden />
          </Link>
        </Button>
      )}
    </>
  );
}

export default async function SettingsPage({ params, searchParams }: PageProps<"/settings/[[...section]]">) {
  const owner = await requireAccess("passkey");
  const { id, email } = owner;
  const [{ section = ["general"] }, { before }] = await Promise.all([params, searchParams]);
  const current = sections.find(({ id }) => id === section.join("/"));
  if (!current) notFound();
  return (
    <>
      <PageHeader
        title={
          current.id === "general" ? (
            <>
              <span className="phone:hidden">{current.label}</span>
              <span className="desk:hidden">Settings</span>
            </>
          ) : (
            current.label
          )
        }
        back={
          current.id !== "general" && (
            <Button asChild variant="ghost" className="-ml-2 desk:hidden">
              <Link href="/settings">
                <ArrowLeft aria-hidden />
                Settings
              </Link>
            </Button>
          )
        }
      />
      {current.id === "general" && <SectionList />}
      <Revalidate at={now()} />
      <div className="grid gap-4 *:min-w-0">
        {current.id === "general" && <General id={id} email={email} />}
        {current.id === "claude" && <AgentAccounts agent="claude" ownerId={id} replacesShared={!owner.isTest} />}
        {current.id === "opencode" && <AgentAccounts agent="opencode" ownerId={id} replacesShared={!owner.isTest} />}
        {current.id === "secrets" && <Secrets ownerId={id} />}
        {current.id === "tokens" && <BotTokens ownerId={id} />}
        {current.id === "write" && <Write ownerId={id} />}
        {current.id === "servers" && <Servers personId={id} />}
        {current.id === "approving" && <Approving email={email} />}
        {current.id === "audit" && <Audit owner={owner} before={Number(before)} />}
      </div>
    </>
  );
}
