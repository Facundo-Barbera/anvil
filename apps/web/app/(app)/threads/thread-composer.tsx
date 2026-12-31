"use client";

import type { Attachment, ModelChoice } from "@anvil/protocol";
import { Composer } from "@anvil/ui/composer";
import { useState, type ReactNode } from "react";
import type { ActionResult } from "../action-dialog";
import { post } from "../ask";
import { useDraft } from "../drafts";
import { modelChoices } from "../model-choice";
import type { ThreadMessage } from "./[id]/messages";

export type Draft = ModelChoice & { message: string; attachments: Attachment[] };

// What was written, before its files are stored.
export type Written = ModelChoice & { message: string; files: File[] };

async function upload(files: File[]): Promise<Attachment[]> {
  const answer = await post<{ id: string; url: string }[]>("/api/uploads", { count: files.length });
  if ("error" in answer) throw new Error(answer.error);
  const places = answer.data;
  return Promise.all(
    files.map(async (file, index) => {
      const { id, url } = places[index];
      const type = file.type || "application/octet-stream";
      const response = await fetch(url, { method: "PUT", body: file, headers: { "Content-Type": type } });
      if (!response.ok) throw new Error("The file was not stored");
      return { id, name: file.name, type, size: file.size };
    }),
  );
}

type Send = () => Promise<ActionResult>;

// What has no files is kept right away. Files can only be kept once they are stored.
export function deliver({ files, ...rest }: Written, prepare: (draft: Draft) => Send): Send {
  if (!files.length) return prepare({ ...rest, attachments: [] });
  return async () => {
    const attachments = await upload(files).catch(() => null);
    return attachments ? prepare({ ...rest, attachments })() : { error: "The files could not be uploaded. Try again." };
  };
}

// How a message looks from the moment it is sent until anvil shows it back.
export const outgoing = (id: string, { message, files }: { message: string; files: Pick<File, "name">[] }): ThreadMessage => ({
  id,
  role: "user",
  metadata: { delivery: "sending" },
  parts: [
    { type: "text", text: message },
    ...files.map(({ name }) => ({ type: "data-file" as const, data: { name } })),
  ],
});

type Props = {
  // What was written here and not sent is kept under this name.
  place: string;
  label: string;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  // What it uses until another one is chosen here.
  choice: ModelChoice;
  onSend: (written: Written) => Promise<ActionResult>;
  onStop?: () => void;
  children?: ReactNode;
};

export function ThreadComposer({ place, label, placeholder, autoFocus, disabled, choice, onSend, onStop, children }: Props) {
  const [chosen, setChosen] = useState<ModelChoice>();
  const value = chosen ?? choice;
  const [text, setText] = useDraft(place);

  async function send(message: string, files: File[]) {
    const result = await onSend({ ...value, message: message || "See the attached files.", files });
    // From here on the thread says it.
    if (!result.error) setChosen((now) => (now === chosen ? undefined : now));
    return result;
  }

  return (
    <Composer
      label={label}
      placeholder={placeholder}
      model={modelChoices({ value, onChange: setChosen })}
      autoFocus={autoFocus}
      disabled={disabled}
      text={text}
      onText={setText}
      onStop={onStop}
      onSend={send}
    >
      {children}
    </Composer>
  );
}
