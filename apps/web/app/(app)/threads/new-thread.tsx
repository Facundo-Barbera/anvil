"use client";

import { Choice } from "@anvil/ui/choice";
import { PageHeader } from "@anvil/ui/page-header";
import { Plus } from "lucide-react";
import { useState } from "react";
import type { Named } from "@/lib/delegation/sources";
import { AddProject } from "../add-project";
import { useGoing } from "../going";
import { ThreadList } from "../thread-list";
import { useThreads } from "../thread-store";
import { StartingThread, type Started } from "./starting-thread";
import { startThread } from "./thread-actions";
import { deliver, ThreadComposer, type Written } from "./thread-composer";

export function NewThread({ projects, firstProject }: { projects: Named[]; firstProject: string }) {
  const { go } = useGoing();
  const { begin } = useThreads();
  const [projectId, setProjectId] = useState(firstProject);
  const [adding, setAdding] = useState(false);
  const [sent, setSent] = useState<Started>();

  async function send(written: Written) {
    const started = { ...written, projectName: projects.find(({ id }) => id === projectId)?.name ?? "No project" };
    setSent(started);
    const result = await deliver(written, (draft) => startThread({ ...draft, projectId: projectId || undefined })).catch(() => ({
      error: "anvil could not be reached. Your message is still here, so try again.",
    }));
    if (!("id" in result) || !result.id) {
      setSent(undefined);
      return result;
    }
    begin(result.id, started);
    go(`/threads/${result.id}`);
    return {};
  }

  return (
    <>
      {sent && <StartingThread started={sent} />}
      {/* It stays, so that a thread that could not start gives back its text and files. */}
      <div hidden={sent !== undefined} className="mx-auto w-full max-w-176 desk:pt-[22dvh]">
        <div className="grid gap-5 *:min-w-0">
          <PageHeader title="New thread" />
          <ThreadComposer place="new" autoFocus label="Ask for anything" onSend={send}>
            <Choice
              label="Project"
              value={projectId}
              onChange={setProjectId}
              options={[...projects.map(({ id, name }) => ({ value: id, label: name })), { value: "", label: "No project" }]}
              action={{ label: "Add project", icon: Plus, onSelect: () => setAdding(true) }}
            />
          </ThreadComposer>
          <AddProject open={adding} onOpenChange={setAdding} onAdded={setProjectId} />
          <section aria-label="Your threads" className="grid gap-3 pt-2 desk:hidden">
            <ThreadList />
          </section>
        </div>
      </div>
    </>
  );
}
