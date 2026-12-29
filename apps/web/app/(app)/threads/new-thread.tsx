"use client";

import { Select } from "@anvil/ui/field";
import { useRouter } from "next/navigation";
import { useState } from "react";
import type { Named } from "@/lib/delegation/sources";
import { AddProject } from "../add-project";
import { startThread } from "./thread-actions";
import { ThreadComposer } from "./thread-composer";

export function NewThread({ projects, lastProject }: { projects: Named[]; lastProject?: string }) {
  const router = useRouter();
  const [projectId, setProjectId] = useState(lastProject ?? projects[0]?.id ?? "");
  return (
    <ThreadComposer
      autoFocus
      label="Ask for anything"
      onSend={async (draft) => {
        const result = await startThread({ ...draft, projectId: projectId || undefined });
        if (result.id) router.push(`/threads/${result.id}`);
        return result;
      }}
    >
      <Select
        aria-label="Project"
        className="w-auto max-w-full"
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
  );
}
