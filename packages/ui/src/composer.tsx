"use client";

import type { ChatStatus } from "ai/ui";
import { Send, Square } from "lucide-react";
import { useState } from "react";
import { Button } from "./button";
import { Field, Textarea } from "./field";

type ComposerProps = {
  label: string;
  status: ChatStatus;
  onSend: (text: string) => void;
  onStop?: () => void;
  sendLabel?: string;
  disabled?: boolean;
};

export function Composer({ label, status, onSend, onStop, sendLabel = "Send", disabled }: ComposerProps) {
  const [text, setText] = useState("");
  const busy = status === "submitted" || status === "streaming";
  const ready = !busy && !disabled && text.trim() !== "";

  function send() {
    if (!ready) return;
    onSend(text.trim());
    setText("");
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
      className="grid gap-3 rounded-lg border bg-card p-4"
    >
      <Field label={label}>
        <Textarea
          value={text}
          disabled={disabled}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            send();
          }}
        />
      </Field>
      <div className="flex flex-wrap items-center gap-2">
        {busy && onStop ? (
          <Button onClick={onStop}>
            <Square aria-hidden />
            Stop
          </Button>
        ) : (
          <Button type="submit" variant="default" disabled={!ready}>
            <Send aria-hidden />
            {sendLabel}
          </Button>
        )}
        <span className="text-sm text-muted-foreground max-md:hidden">Enter sends, Shift and Enter adds a line</span>
      </div>
    </form>
  );
}
