"use client";

import { Choice } from "@anvil/ui/choice";
import { Field } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { GITHUB_APP_URL } from "@anvil/server/mcp/links";
import { ActionDialog } from "./action-dialog";
import { addProject, listRepositories } from "./projects";

function RepositoryChoice() {
  const [found, setFound] = useState<Partial<Awaited<ReturnType<typeof listRepositories>>>>();
  useEffect(() => {
    let open = true;
    void listRepositories()
      .catch(() => ({ error: "anvil could not be reached. Close this and try again." }))
      .then((result) => open && setFound(result));
    return () => {
      open = false;
    };
  }, []);

  if (!found) return <p role="status">Looking for your repositories</p>;
  if ("error" in found && found.error) return <Notice kind="error" title={found.error} />;
  const reached = "repositories" in found && found.repositories ? found.repositories : [];
  const free = reached.filter(({ project }) => !project);
  return (
    <>
      {free.length > 0 ? (
        <Field label="Repository">
          <Choice
            label="Repository"
            name="repository"
            options={free.map(({ repository, private: hidden }) => ({ value: repository, label: repository, note: hidden ? "Private" : undefined }))}
          />
        </Field>
      ) : (
        <p>{reached.length ? "Every repository anvil can see is already a project." : "anvil sees none of your repositories yet."}</p>
      )}
      <p className="text-sm text-muted-foreground">
        Is one missing?{" "}
        <a href={GITHUB_APP_URL} target="_blank" rel="noreferrer">
          Give anvil access on GitHub
        </a>
      </p>
    </>
  );
}

type Props = { open?: boolean; onOpenChange?: (open: boolean) => void; onAdded?: (id: string) => void };

export function AddProject({ open, onOpenChange, onAdded }: Props) {
  return (
    <ActionDialog
      trigger="Add project"
      open={open}
      onOpenChange={onOpenChange}
      icon={<Plus aria-hidden />}
      title="Add project"
      action={async (form) => {
        const repository = form.get("repository");
        if (!repository) return { error: "There is no repository to add." };
        const result = await addProject(String(repository));
        if ("error" in result) return result;
        onAdded?.(result.id);
        return {};
      }}
    >
      <RepositoryChoice />
    </ActionDialog>
  );
}
