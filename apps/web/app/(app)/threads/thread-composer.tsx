"use client";

import type { Attachment, Model } from "@anvil/protocol";
import { Composer } from "@anvil/ui/composer";
import { useState, type ReactNode } from "react";
import type { ActionResult } from "../action-dialog";
import { useDraft } from "../drafts";
import type { ThreadMessage } from "./[id]/messages";
import { models } from "./format";
import { prepareUploads } from "./thread-actions";

export type Draft = { message: string; model: Model; attachments: Attachment[] };

// What was written, before its files are stored.
export type Written = { message: string; model: Model; files: File[] };

async function upload(files: File[]): Promise<Attachment[]> {
  if (!files.length) return [];
  const places = await prepareUploads(files.length);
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

export async function deliver<Result extends ActionResult>({ files, ...rest }: Written, send: (draft: Draft) => Promise<Result>) {
  const attachments = await upload(files).catch(() => null);
  return attachments ? send({ ...rest, attachments }) : { error: "The files could not be uploaded. Try again." };
}

// How a message looks from the moment it is sent until anvil shows it back.
export const outgoing = (id: string, { message, files }: Pick<Written, "message" | "files">): ThreadMessage => ({
  id,
  role: "user",
  metadata: { delivery: "sending" },
  parts: [
    { type: "text", text: message },
    ...files.map(({ name, type }) => ({ type: "file" as const, filename: name, mediaType: type, url: "" })),
  ],
});

type Props = {
  // What was written here and not sent is kept under this name.
  place: string;
  label: string;
  placeholder?: string;
  autoFocus?: boolean;
  disabled?: boolean;
  model?: Model;
  onSend: (written: Written) => Promise<ActionResult>;
  onStop?: () => void;
  children?: ReactNode;
};

export function ThreadComposer({ place, label, placeholder, autoFocus, disabled, model: first = "sonnet", onSend, onStop, children }: Props) {
  const [model, setModel] = useState(first);
  const [text, setText] = useDraft(place);
  return (
    <Composer
      label={label}
      placeholder={placeholder}
      model={{
        value: model,
        options: Object.entries(models).map(([id, { name, use }]) => ({ value: id, label: name, note: use })),
        onChange: (next) => setModel(next as Model),
      }}
      autoFocus={autoFocus}
      disabled={disabled}
      text={text}
      onText={setText}
      onStop={onStop}
      onSend={(message, files) => onSend({ message: message || "See the attached files.", model, files })}
    >
      {children}
    </Composer>
  );
}
