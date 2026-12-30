"use client";

import { Select } from "@anvil/ui/field";
import { MessageList } from "@anvil/ui/message-list";
import { useState } from "react";
import type { Named } from "@/lib/delegation/sources";
import { AddProject } from "../add-project";
import { useGoing } from "../going";
import { useThreads } from "../thread-store";
import { startThread } from "./thread-actions";
import { ThreadComposer, type Draft } from "./thread-composer";

export function NewThread({ projects, firstProject }: { projects: Named[]; firstProject: string }) {
  const { go } = useGoing();
  const { add, load } = useThreads();
  const [projectId, setProjectId] = useState(firstProject);
  const [sent, setSent] = useState<string>();

  async function send(draft: Draft) {
    setSent(draft.message);
    const result = await startThread({ ...draft, projectId: projectId || undefined }).catch(() => ({
      id: undefined,
      error: "anvil could not be reached. Your message is still here, so try again.",
    }));
    if (!result.id) {
      setSent(undefined);
      return result;
    }
    add({
      id: result.id,
      title: draft.message.split("\n")[0].slice(0, 80),
      state: "queued",
      waitingFor: null,
      noRoom: null,
      projectId: projectId || null,
      projectName: projects.find(({ id }) => id === projectId)?.name ?? null,
      createdByName: "you",
      updatedAt: new Date().toISOString(),
      latestPlan: null,
      planApproved: false,
      notPushed: false,
      turns: [],
      silentMs: null,
      startSeconds: null,
      longTask: false,
    });
    await load(result.id);
    go(`/threads/${result.id}`);
    return result;
  }

  return (
    <>
      {sent !== undefined && (
        <MessageList
          assistant="Claude"
          waiting="Starting the thread"
          status="submitted"
          messages={[{ id: "sent", role: "user", parts: [{ type: "text", text: sent }] }]}
        />
      )}
      <div hidden={sent !== undefined}>
        <ThreadComposer autoFocus label="Ask for anything" onSend={send}>
          <Select
            aria-label="Project"
            className="w-auto max-w-52"
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
          >
            {projects.map(({ id, name }) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
            <option value="">No project</option>
          </Select>
          <AddProject onAdded={setProjectId} />
        </ThreadComposer>
      </div>
    </>
  );
}
