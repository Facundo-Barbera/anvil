"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Notice } from "@anvil/ui/notice";
import { Pencil, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { post } from "../../ask";
import { composer, joined, useDraft, useDraftFiles, useWanted, writeIn } from "../../drafts";
import { useThreads } from "../../thread-store";
import type { ThreadView } from "./load";
import type { ThreadMessage } from "./messages";

const textOf = ({ parts }: ThreadMessage) => parts.flatMap((part) => (part.type === "text" ? [part.text] : [])).join("\n\n");
const filesOf = ({ parts }: ThreadMessage) => parts.flatMap((part) => (part.type === "data-file" ? [(part.data as { name: string }).name] : []));

type Props = { thread: ThreadView["thread"]; messages: ThreadMessage[]; about: (message: ThreadMessage) => ReactNode };

// What the agent did not read yet. It can read a message in the moment somebody takes it back, and only its worker knows,
// so nothing is called removed before anvil says so.
export function Unread({ thread: { id: threadId, sent }, messages, about }: Props) {
  const { act } = useThreads();
  const [wanted, change] = useWanted(threadId);
  const [, setText] = useDraft(threadId);
  const [, setFiles] = useDraftFiles(threadId);
  const [error, setError] = useState<string>();
  const forget = useCallback((id: string) => change((now) => Object.fromEntries(Object.entries(now).filter(([other]) => other !== id))), [change]);

  const late = sent.filter(({ id, delivered_at }) => delivered_at && wanted[id]);

  useEffect(() => {
    for (const { id, message, attachments, removed_at } of sent) {
      if (!removed_at || !wanted[id]) continue;
      forget(id);
      if (wanted[id] !== "edit") continue;
      setText((now) => joined(message, now));
      setFiles((now) => [...attachments, ...now]);
      writeIn(composer);
    }
  }, [sent, wanted, forget, setText, setFiles]);

  async function take(id: string, what: "remove" | "edit") {
    setError(undefined);
    change((now) => ({ ...now, [id]: what }));
    const { error } = await act(threadId, {}, async () => {
      const answer = await post(`/api/threads/${encodeURIComponent(threadId)}`, { action: "remove", message: id });
      return "error" in answer ? { error: answer.error } : {};
    });
    if (!error) return;
    forget(id);
    setError(error);
  }

  return (
    <>
      {error && <Notice kind="error" title={error} />}
      {late.map(({ id, message }) => (
        <Notice key={id} kind="warning" title="The agent already read this message, so it was not removed">
          <p className="line-clamp-2 wrap-anywhere">{message}</p>
          <Button variant="secondary" onClick={() => forget(id)}>Close</Button>
        </Notice>
      ))}
      {messages.length > 0 && (
        <section aria-label="Not read yet" className="grid max-h-[30dvh] gap-1 overflow-y-auto rounded-lg bg-muted p-1 *:min-w-0 short:max-h-20">
          {messages.map((message) => {
            const files = filesOf(message);
            const stored = message.metadata?.delivery === "waiting" && !wanted[message.id];
            return (
              <article key={message.id} aria-label="Request" className="flex flex-wrap items-center gap-x-2 rounded-md py-1 pl-2 text-sm">
                <div className="grid min-w-48 flex-1 gap-0.5">
                  <p className="line-clamp-2 whitespace-pre-wrap wrap-anywhere">{textOf(message)}</p>
                  {files.length > 0 && <p className="truncate text-xs text-muted-foreground">Files: {files.join(", ")}</p>}
                  <p className="text-xs text-muted-foreground">
                    {about(wanted[message.id] ? { ...message, metadata: { ...message.metadata, delivery: "removing" } } : message)}
                  </p>
                </div>
                {stored && (
                  <div className="ml-auto flex">
                    <Button variant="ghost" onClick={() => void take(message.id, "edit")}>
                      <Pencil aria-hidden />
                      Edit
                    </Button>
                    <Button variant="ghost" onClick={() => void take(message.id, "remove")}>
                      <Trash2 aria-hidden />
                      Remove
                    </Button>
                  </div>
                )}
              </article>
            );
          })}
        </section>
      )}
    </>
  );
}
