"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Textarea } from "@anvil/ui/components/ui/textarea";
import { Field } from "@anvil/ui/field";
import { MessageSquarePlus, MessageSquareText, X } from "lucide-react";
import type { Remark } from "@anvil/server/plans/threads";

// The comments of a review that is being written, by section. A comment without text is one that was just opened.
export type Comments = {
  texts: Record<string, string>;
  write: (id: string, text: string) => void;
  remove: (id: string) => void;
  // Opens the comment of a section, and writes in it.
  start: (id: string) => void;
};

export const commentField = (id: string) => () => document.querySelector<HTMLTextAreaElement>(`textarea[data-comment="${CSS.escape(id)}"]`);

type On = { id: string; name: string; comments: Comments | null };

export function CommentButton({ id, name, comments, short }: On & { short?: boolean }) {
  if (!comments) return null;
  const written = comments.texts[id] !== undefined;
  return (
    <Button
      variant="ghost"
      aria-label={written ? `Your comment on ${name}` : `Comment on ${name}`}
      title={written ? undefined : "Comment"}
      onClick={() => comments.start(id)}
      // On a phone the rest of a row opens it.
      className="relative z-10 whitespace-nowrap"
    >
      {written ? <MessageSquareText aria-hidden /> : <MessageSquarePlus aria-hidden />}
      {written ? "1 comment" : !short && "Comment"}
    </Button>
  );
}

export function RemarkQuote({ remark: { by, version, text }, title }: { remark: Remark; title?: string }) {
  return (
    <blockquote className="border-l-2 border-accent px-4 py-1 whitespace-pre-wrap wrap-anywhere">
      {by} asked in version {version}
      {title && `, ${title}`}: {text}
    </blockquote>
  );
}

// What was asked about a section before, and what this review says about it.
export function SectionComment({ id, name, comments, remarks }: On & { remarks: Remark[] }) {
  const text = comments?.texts[id];
  return (
    <>
      {remarks
        .filter(({ section_id }) => section_id === id)
        .map((remark, index) => (
          <RemarkQuote key={index} remark={remark} />
        ))}
      {comments && text !== undefined && (
        <div className="grid max-w-[76ch] justify-items-start gap-1 *:first:w-full">
          <Field label={`Your comment on ${name}`}>
            <Textarea data-comment={id} value={text} onChange={({ target }) => comments.write(id, target.value)} />
          </Field>
          <Button variant="ghost" onClick={() => comments.remove(id)}>
            <X aria-hidden />
            Remove comment
          </Button>
        </div>
      )}
    </>
  );
}
