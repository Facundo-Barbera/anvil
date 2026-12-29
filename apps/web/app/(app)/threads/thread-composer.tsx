"use client";

import type { Attachment, Model } from "@anvil/protocol";
import { Composer } from "@anvil/ui/composer";
import { Select } from "@anvil/ui/field";
import { useState, type ReactNode } from "react";
import type { ActionResult } from "../action-dialog";
import { models } from "./format";
import { prepareUploads } from "./thread-actions";

export type Draft = { message: string; model: Model; attachments: Attachment[] };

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

type Props = {
  label: string;
  autoFocus?: boolean;
  docked?: boolean;
  model?: Model;
  onSend: (draft: Draft) => Promise<ActionResult>;
  onStop?: () => void;
  children?: ReactNode;
};

export function ThreadComposer({ label, autoFocus, docked, model: first = "sonnet", onSend, onStop, children }: Props) {
  const [model, setModel] = useState(first);
  return (
    <Composer
      label={label}
      autoFocus={autoFocus}
      docked={docked}
      onStop={onStop}
      onSend={async (message, files) => {
        const attachments = await upload(files).catch(() => null);
        if (!attachments) return { error: "The files could not be uploaded. Try again." };
        return onSend({ message: message || "See the attached files.", model, attachments });
      }}
    >
      {children}
      <Select
        aria-label="Model"
        className="w-auto max-w-full"
        value={model}
        onChange={(event) => setModel(event.target.value as Model)}
      >
        {Object.entries(models).map(([id, { name, use }]) => (
          <option key={id} value={id}>
            {name}, {use}
          </option>
        ))}
      </Select>
    </Composer>
  );
}
