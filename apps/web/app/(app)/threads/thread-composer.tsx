"use client";

import type { Attachment, ModelChoice } from "@anvil/protocol";
import { Composer } from "@anvil/ui/composer";
import { Button } from "@anvil/ui/button";
import { Archive, Undo2 } from "lucide-react";
import { useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { ActionResult } from "../action-dialog";
import { openCodeChoices, type OpenCode } from "../agent-choice";
import { post } from "../ask";
import { composer, joined, sentFrom, useAwaited, useDraft, useDraftFiles, useStash, writeIn, type Held } from "../drafts";
import { modelChoices, usable } from "../model-choice";
import type { ThreadMessage } from "./[id]/messages";

// Claude has a model of anvil, and OpenCode one of its own.
type Uses = Partial<ModelChoice> & { agent_model?: string };

export type Draft = Uses & { message: string; attachments: Attachment[] };

// What was written, before its files are stored.
export type Written = Uses & { message: string; files: Held[] };

// Those that anvil already has go along as they are.
async function upload(files: Held[]): Promise<Attachment[]> {
  const fresh = files.filter((file) => file instanceof File);
  if (!fresh.length) return files as Attachment[];
  const answer = await post<{ id: string; url: string }[]>("/api/uploads", { count: fresh.length });
  if ("error" in answer) throw new Error(answer.error);
  const places = answer.data;
  return Promise.all(
    files.map(async (file) => {
      if (!(file instanceof File)) return file;
      const { id, url } = places[fresh.indexOf(file)];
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
  if (!files.some((file) => file instanceof File)) return prepare({ ...rest, attachments: files as Attachment[] });
  return async () => {
    const attachments = await upload(files).catch(() => null);
    return attachments ? prepare({ ...rest, attachments })() : { error: "The files could not be uploaded. Try again." };
  };
}

// How a message looks from the moment it is sent until anvil shows it back.
export const outgoing = (id: string, { message, files }: { message: string; files: { name: string }[] }): ThreadMessage => ({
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
  // The Claude account that will do the work has no usage credits.
  noCredits?: boolean;
  // Set when OpenCode does the work, which has models of its own.
  openCode?: OpenCode;
  onSend: (written: Written) => Promise<ActionResult>;
  onStop?: () => void;
  children?: ReactNode;
};

export function ThreadComposer({ place, label, placeholder, autoFocus, disabled, choice, noCredits, openCode, onSend, onStop, children }: Props) {
  const [chosen, setChosen] = useState<ModelChoice>();
  const [itsOwn, setItsOwn] = useState<string | null>();
  const value = chosen ?? choice;
  const agentModel = itsOwn ?? openCode?.saved ?? null;
  const [text, setText] = useDraft(place);
  const [files, setFiles] = useDraftFiles(place);
  const stash = useStash(place);
  // Which of the texts that were sent from here shows now.
  const recalled = useRef(-1);
  useAwaited(place, composer);

  const put = (next: string) => {
    setText(() => next);
    writeIn(composer);
  };
  function bringBack() {
    if (stash.last === undefined) return;
    put(joined(stash.last, text));
    stash.drop();
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    const { key, ctrlKey, metaKey, shiftKey, altKey, repeat, currentTarget } = event;
    if (event.nativeEvent.isComposing || shiftKey || altKey) return;
    if (key.toLowerCase() === "s" && (ctrlKey || metaKey)) {
      event.preventDefault();
      if (repeat) return;
      if (!text.trim()) return bringBack();
      stash.putAway(text);
      setText(() => "");
    }
    if (ctrlKey || metaKey || (key !== "ArrowUp" && key !== "ArrowDown")) return;
    const sent = sentFrom(place);
    const shows = text !== "" && sent[recalled.current] === text;
    const up = key === "ArrowUp";
    // Inside a text the arrows move the cursor.
    const { selectionStart, selectionEnd } = currentTarget;
    if (shows ? (up ? text.slice(0, selectionStart) : text.slice(selectionEnd)).includes("\n") : text || !up || !sent.length) return;
    event.preventDefault();
    recalled.current = shows ? Math.max(0, recalled.current + (up ? -1 : 1)) : sent.length - 1;
    put(sent[recalled.current] ?? "");
  }

  async function send(message: string, files: Held[]) {
    recalled.current = -1;
    const result = await onSend({ ...(openCode ? { agent_model: agentModel ?? undefined } : usable(value, noCredits)), message: message || "See the attached files.", files });
    // From here on the thread says it.
    if (!result.error) {
      setChosen((now) => (now === chosen ? undefined : now));
      setItsOwn((now) => (now === itsOwn ? undefined : now));
    }
    return result;
  }

  return (
    <div className="grid gap-2 *:min-w-0">
      {stash.last !== undefined && (
        <div role="group" aria-label="Text you put away" className="flex min-h-10 items-center gap-2 rounded-lg bg-tint p-1 pl-3 text-sm">
          <Archive aria-hidden className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">
            <span className="text-muted-foreground">Put away: </span>
            {stash.last}
          </span>
          <Button variant="ghost" onClick={bringBack}>
            <Undo2 aria-hidden />
            Bring back
          </Button>
        </div>
      )}
      <Composer
        label={label}
        placeholder={placeholder}
        model={openCode ? openCodeChoices({ ...openCode, value: agentModel, onChange: setItsOwn }) : modelChoices({ value, onChange: setChosen, noCredits })}
        autoFocus={autoFocus}
        disabled={disabled}
        text={text}
        onText={setText}
        files={files}
        onFiles={setFiles}
        onKeyDown={onKeyDown}
        onStop={onStop}
        onSend={send}
      >
        {children}
      </Composer>
    </div>
  );
}
