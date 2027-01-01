"use client";

import { defaultAgent, defaultChoice, readChoice, type Agent } from "@anvil/protocol";
import { Choice } from "@anvil/ui/choice";
import { PageHeader } from "@anvil/ui/page-header";
import { Plus } from "lucide-react";
import { useState } from "react";
import { accountOf } from "@/lib/claude/account-of";
import type { Agents } from "@/lib/claude/accounts";
import type { Project } from "@/lib/delegation/sources";
import { AddProject } from "../add-project";
import { AgentChoice, offeredOn } from "../agent-choice";
import { ClaudeChoice } from "../claude-choice";
import { remember } from "../drafts";
import { useGoing } from "../going";
import { ThreadList } from "../thread-list";
import { useThreads } from "../thread-store";
import { ThreadComposer, type Written } from "./thread-composer";

export function NewThread({ projects, accounts, offered, asked }: Agents & { projects: Project[]; asked?: string }) {
  const { go } = useGoing();
  const { threads, start } = useThreads();
  // Without a project in the address it is that of the last thread.
  const [projectId, setProjectId] = useState(() => {
    const wanted = asked ?? (threads.find(({ place }) => place === "current") ?? threads[0])?.projectId;
    return projects.find(({ id }) => id === wanted)?.id ?? "";
  });
  const [planFirst, setPlanFirst] = useState(false);
  const [chosenAgent, setAgent] = useState<Agent>();
  const [chosenAccount, setAccount] = useState<string>();
  const [adding, setAdding] = useState(false);
  const project = projects.find(({ id }) => id === projectId);
  const agent = chosenAgent ?? project?.agent ?? defaultAgent;
  // One that was chosen for the other agent does not count.
  const claudeAccountId = accounts[agent].find(({ id }) => id === chosenAccount)?.id;
  const account = accounts[agent].find(({ id }) => id === claudeAccountId) ?? accountOf(accounts[agent], project?.name);
  const openCode = agent === "opencode" ? { saved: project?.agent === agent ? project.agent_model : null, models: offeredOn(offered, account) } : undefined;

  // The browser names the thread, so that it has its address and takes more text from this moment.
  async function send(written: Written) {
    const id = `thr_${crypto.randomUUID().replaceAll("-", "")}`;
    if (written.message) remember(id, written.message);
    start(id, written, { projectId: project?.id ?? null, projectName: project?.name ?? null, planFirst, agent, claudeAccountId });
    go(`/threads/${id}`);
    return {};
  }

  return (
    <div className="mx-auto w-full max-w-176 desk:pt-[22dvh]">
      <div className="grid gap-5 *:min-w-0">
        <PageHeader title="New thread" />
        <ThreadComposer
          place="new"
          autoFocus
          label="Ask for anything"
          choice={(project && readChoice(project)) ?? defaultChoice}
          noCredits={account?.no_usage_credits}
          openCode={openCode}
          onSend={send}
        >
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
          <AgentChoice value={agent} onChange={setAgent} />
          <ClaudeChoice agent={agent} accounts={accounts[agent]} project={project?.name} value={claudeAccountId} onChange={setAccount} />
        </ThreadComposer>
        <AddProject open={adding} onOpenChange={setAdding} onAdded={setProjectId} />
        <section aria-label="Your threads" className="grid gap-3 pt-2 desk:hidden">
          <ThreadList />
        </section>
      </div>
    </div>
  );
}
