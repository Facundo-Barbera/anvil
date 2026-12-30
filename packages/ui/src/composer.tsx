"use client";

import { ArrowUp, File as FileIcon, Paperclip, Square, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Notice } from "./notice";

type ComposerProps = {
  label: string;
  autoFocus?: boolean;
  onSend: (text: string, files: File[]) => Promise<{ error?: string }>;
  onStop?: () => void;
  children?: ReactNode;
};

export function Composer({ label, autoFocus, onSend, onStop, children }: ComposerProps) {
  const picker = useRef<HTMLInputElement>(null);
  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [sending, setSending] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string>();
  const ready = !sending && (text.trim() !== "" || files.length > 0);
  const showSend = !onStop || sending || ready;
  const attach = (list: FileList) => setFiles((current) => [...current, ...list]);

  async function send() {
    if (!ready) return;
    setSending(true);
    const result = await onSend(text.trim(), files).catch(() => ({
      error: "anvil could not be reached. Your message is still here, so try again.",
    }));
    setSending(false);
    setError(result.error);
    if (result.error) return;
    setText("");
    setFiles([]);
  }

  return (
    <div className="grid gap-2">
      {error && <Notice kind="error" title={error} />}
      <div
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          attach(event.dataTransfer.files);
        }}
        className={cn("grid gap-2 rounded-lg border border-input bg-card p-3", dragging && "bg-accent")}
      >
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-2">
            {files.map((file, index) => (
              <li key={index} className="flex max-w-full items-center gap-2 rounded-md border px-2 py-1 text-sm">
                <FileIcon aria-hidden className="size-4 shrink-0" />
                <span className="truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  disabled={sending}
                  onClick={() => setFiles(files.filter((other) => other !== file))}
                >
                  <X aria-hidden className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          aria-label={label}
          placeholder={label}
          autoFocus={autoFocus}
          readOnly={sending}
          value={text}
          onChange={(event) => setText(event.target.value)}
          onPaste={(event) => {
            if (!event.clipboardData.files.length) return;
            event.preventDefault();
            attach(event.clipboardData.files);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            void send();
          }}
          className="field-sizing-content max-h-64 min-h-16 w-full max-md:min-h-11 resize-none bg-transparent p-1 placeholder:text-muted-foreground"
        />
        <div className="flex flex-wrap items-center gap-2">
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            onChange={(event) => {
              if (event.target.files) attach(event.target.files);
              event.target.value = "";
            }}
          />
          <Button aria-label="Attach files" disabled={sending} onClick={() => picker.current?.click()}>
            <Paperclip aria-hidden />
          </Button>
          {children}
          <div className="ml-auto flex gap-2">
            {onStop && (
              <Button onClick={onStop}>
                <Square aria-hidden />
                Stop
              </Button>
            )}
            {showSend && (
              <Button variant="default" disabled={!ready} onClick={() => void send()}>
                <ArrowUp aria-hidden />
                {sending ? "Sending" : "Send"}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
