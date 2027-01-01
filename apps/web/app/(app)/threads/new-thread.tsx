"use client";

import { defaultChoice, readChoice } from "@anvil/protocol";
import { Choice } from "@anvil/ui/choice";
import { PageHeader } from "@anvil/ui/page-header";
import { Plus } from "lucide-react";
import { useState } from "react";
import { accountOf } from "@anvil/server/claude/account-of";
import type { ClaudeAccount } from "@anvil/server/claude/accounts";
import type { Project } from "@/lib/delegation/sources";
import { AddProject } from "../add-project";
import { ClaudeChoice } from "../claude-choice";
import { remember } from "../drafts";
import { useGoing } from "../going";
import { ThreadList } from "../thread-list";
import { useThreads } from "../thread-store";
import { ThreadComposer, type Written } from "./thread-composer";

export function NewThread({ projects, accounts, asked }: { projects: Project[]; accounts: ClaudeAccount[]; asked?: string }) {
  const { go } = useGoing();
  const { threads, start } = useThreads();
  // Without a project in the address it is that of the last thread.
  const [projectId, setProjectId] = useState(() => {
    const wanted = asked ?? (threads.find(({ place }) => place === "current") ?? threads[0])?.projectId;
    return projects.find(({ id }) => id === wanted)?.id ?? "";
  });
  const [planFirst, setPlanFirst] = useState(false);
  const [claudeAccountId, setAccount] = useState<string>();
  const [adding, setAdding] = useState(false);
  const project = projects.find(({ id }) => id === projectId);
  const account = accounts.find(({ id }) => id === claudeAccountId) ?? accountOf(accounts, project?.name);

  // The browser names the thread, so that it has its address and takes more text from this moment.
  async function send(written: Written) {
    const id = `thr_${crypto.randomUUID().replaceAll("-", "")}`;
    if (written.message) remember(id, written.message);
    start(id, written, { projectId: project?.id ?? null, projectName: project?.name ?? null, planFirst, claudeAccountId });
    go(`/threads/${id}`);
    return {};
  }

  return (
    <div className="mx-auto w-full max-w-176 desk:pt-[22dvh]">
      <div className="grid gap-5 *:min-w-0">
        <PageHeader title="New thread" />
        <ThreadComposer place="new" autoFocus label="Ask for anything" choice={(project && readChoice(project)) ?? defaultChoice} noCredits={account?.no_usage_credits} onSend={send}>
          <Choice
            label="Project"
            value={projectId}
            onChange={setProjectId}
            options={[...projects.map(({ id, name }) => ({ value: id, label: name })), { value: "", label: "No project" }]}
            action={{ label: "Add project", icon: Plus, onSelect: () => setAdding(true) }}
          />
          <Choice
            label="How it starts"
            value={planFirst ? "plan" : "work"}
            onChange={(value) => setPlanFirst(value === "plan")}
            options={[
              { value: "work", label: "Work now", note: "no plan" },
              { value: "plan", label: "Plan first", note: "you approve it" },
            ]}
          />
          <ClaudeChoice accounts={accounts} project={project?.name} value={claudeAccountId} onChange={setAccount} />
        </ThreadComposer>
        <AddProject open={adding} onOpenChange={setAdding} onAdded={setProjectId} />
        <section aria-label="Your threads" className="grid gap-3 pt-2 desk:hidden">
          <ThreadList />
        </section>
      </div>
    </div>
  );
}
