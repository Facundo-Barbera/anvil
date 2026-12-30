"use client";

import { ChatPage } from "@anvil/ui/chat-page";
import { Choice } from "@anvil/ui/choice";
import { MessageList } from "@anvil/ui/message-list";
import { PageHeader } from "@anvil/ui/page-header";
import { Clock, Plus } from "lucide-react";
import { useState } from "react";
import type { Named } from "@/lib/delegation/sources";
import { shortTitle } from "@/lib/threads/title";
import { AddProject } from "../add-project";
import { useGoing } from "../going";
import { ThreadList } from "../thread-list";
import { useThreads } from "../thread-store";
import { startThread } from "./thread-actions";
import { deliver, outgoing, ThreadComposer, type Written } from "./thread-composer";

export function NewThread({ projects, firstProject }: { projects: Named[]; firstProject: string }) {
  const { go } = useGoing();
  const { load } = useThreads();
  const [projectId, setProjectId] = useState(firstProject);
  const [adding, setAdding] = useState(false);
  const [sent, setSent] = useState<Written>();

  async function send(written: Written) {
    setSent(written);
    const result = await deliver(written, (draft) => startThread({ ...draft, projectId: projectId || undefined })).catch(() => ({
      error: "anvil could not be reached. Your message is still here, so try again.",
    }));
    if (!("id" in result) || !result.id) {
      setSent(undefined);
      return result;
    }
    await load(result.id);
    go(`/threads/${result.id}`);
    return {};
  }

  return (
    <>
      {/* The thread looks like itself from the moment it is sent, before it has an address. */}
      {sent && (
        <ChatPage
          title={shortTitle(sent.message.slice(0, 80))}
          about={
            <>
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <Clock aria-hidden className="size-3.5" />
                Starting
              </span>
              {projects.find(({ id }) => id === projectId)?.name ?? "No project"}
            </>
          }
        >
          <MessageList assistant="Claude" waiting="Starting the thread" status="submitted" messages={[outgoing("sent", sent)]} />
          <div className="mx-auto w-full max-w-184 px-4 pb-[max(--spacing(4),env(safe-area-inset-bottom))]">
            <ThreadComposer place="starting" disabled label="Starting the thread" model={sent.model} onSend={send} />
          </div>
        </ChatPage>
      )}
      {/* It stays, so that a thread that could not start gives back its text and files. */}
      <div hidden={sent !== undefined} className="mx-auto w-full max-w-176 md:pt-[22dvh]">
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
          <section aria-label="Your threads" className="grid gap-3 pt-2 md:hidden">
            <ThreadList />
          </section>
        </div>
      </div>
    </>
  );
}
