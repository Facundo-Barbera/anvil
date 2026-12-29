import { Button } from "@anvil/ui/button";
import { EmptyState } from "@anvil/ui/empty-state";
import { Field, Input, Select } from "@anvil/ui/field";
import { PageHeader } from "@anvil/ui/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@anvil/ui/tabs";
import { ArrowRight, CircleCheck, KeyRound, Plus, ScrollText, Send } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { listAudit } from "@/lib/audit/log";
import type { Named } from "@/lib/delegation/sources";
import { listDelegations } from "@/lib/delegation/delegations";
import { directory } from "@/lib/delegation/sources";
import { listActiveWriteGrants } from "@/lib/github/write-grants";
import { requireAccess } from "@/lib/session";
import { listBots } from "@/lib/tokens/bots";
import { ActionDialog } from "../action-dialog";
import { AuditList } from "../threads/audit-list";
import { addBot, addProject, delegate } from "./actions";
import { Approvals } from "./approvals";
import { BotCard } from "./bot-card";
import { WriteAccess } from "./write-access";

export const metadata: Metadata = { title: "Bots and access - anvil" };

const tabs = [
  { id: "tokens", label: "Bots and tokens", icon: KeyRound },
  { id: "write", label: "Write access", icon: Send },
  { id: "approving", label: "Approving for you", icon: CircleCheck },
  { id: "audit", label: "Audit log", icon: ScrollText },
];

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

function AddProject() {
  return (
    <ActionDialog trigger="Add project" icon={<Plus aria-hidden />} title="Add project" action={addProject}>
      <Field label="Project name" note="lowercase letters, digits and hyphens">
        <Input name="name" pattern="[a-z0-9][a-z0-9\-]{0,62}" title="Lowercase letters, digits and hyphens" required />
      </Field>
      <Field label="Repository" note="optional, owner/name">
        <Input name="repository" />
      </Field>
    </ActionDialog>
  );
}

function Choice({ label, name, options }: { label: string; name: string; options: Named[] }) {
  return (
    <Field label={label}>
      <Select name={name} required>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

export default async function Bots({ searchParams }: PageProps<"/bots">) {
  await requireAccess("passkey");
  const query = await searchParams;
  const tab = tabs.find(({ id }) => id === query.tab)?.id ?? "tokens";
  const before = Number(query.before);
  const [bots, projects, grants, delegations, audit] = await Promise.all([
    listBots(),
    directory.projects(),
    listActiveWriteGrants(),
    listDelegations(),
    listAudit({ before: Number.isSafeInteger(before) && before > 0 ? before : undefined }),
  ]);
  const ready = bots.length > 0 && projects.length > 0;

  return (
    <>
      <PageHeader title="Bots and access" />
      <Tabs key={tab} defaultValue={tab}>
        <TabsList aria-label="Bots and access">
          {tabs.map(({ id, label, icon: Icon }) => (
            <TabsTrigger key={id} value={id}>
              <Icon aria-hidden />
              {label}
            </TabsTrigger>
          ))}
        </TabsList>

        <TabsContent value="tokens" className="grid gap-4">
          {bots.length === 0 ? (
            <EmptyState
              title="No bots yet"
              description="A bot starts threads for you from another app. Add one, then give it a token that lasts 90 days."
            >
              <AddBot primary />
            </EmptyState>
          ) : (
            <>
              <div className={intro}>
                <p>Each bot has one token, valid for 90 days. A new token replaces the old one.</p>
                <AddBot />
              </div>
              <div className="grid items-start gap-4 lg:grid-cols-2">
                {bots.map((bot) => (
                  <BotCard key={bot.id} bot={bot} />
                ))}
              </div>
            </>
          )}
        </TabsContent>

        <TabsContent value="write" className="grid gap-4">
          {ready ? (
            <>
              <div className={intro}>
                <p className="max-w-[72ch]">
                  With write access, a bot&apos;s threads can push branches and open pull requests. It is off until you
                  turn it on with your passkey. No thread can push to the default branch.
                </p>
                <AddProject />
              </div>
              <WriteAccess bots={bots} projects={projects} grants={grants} />
              <p className="text-sm text-muted-foreground">
                Turning it off blocks the next push, even while a thread is running. Reading a repository does not need
                write access.
              </p>
            </>
          ) : (
            <EmptyState
              title="No bot can write to a repository"
              description="Write access is off for every bot until you turn it on. You need a bot and a project with a repository first."
            >
              {bots.length === 0 && <AddBot />}
              {projects.length === 0 && <AddProject />}
            </EmptyState>
          )}
        </TabsContent>

        <TabsContent value="approving" className="grid gap-4">
          {ready && (
            <div className={intro}>
              <p className="max-w-[72ch]">
                Only projects with an approval step in .anvil/workflow.yml wait for a decision. These bots can take it for
                you. A bot can never approve a plan it wrote itself.
              </p>
              <ActionDialog
                trigger="Let a bot approve"
                icon={<Plus aria-hidden />}
                title="Let a bot approve"
                description="Its approvals are recorded as made on your behalf."
                passkey
                action={delegate}
              >
                <Choice label="Bot" name="bot" options={bots} />
                <Choice label="Project" name="project" options={projects} />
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
              title="No bot approves for you"
              description="Threads start on their own, so you only need this for projects with an approval step in .anvil/workflow.yml."
            />
          )}
        </TabsContent>

        <TabsContent value="audit" className="grid gap-4">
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
              <Link href={`/bots?tab=audit&before=${audit.next}`}>
                Older entries
                <ArrowRight aria-hidden />
              </Link>
            </Button>
          )}
        </TabsContent>
      </Tabs>
    </>
  );
}
