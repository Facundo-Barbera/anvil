"use client";

import { ArrowUp, File as FileIcon, Paperclip, Square, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { cn } from "./cn";
import { Notice } from "./notice";

type ComposerProps = {
  label: string;
  autoFocus?: boolean;
  disabled?: boolean;
  text: string;
  onText: (change: (text: string) => string) => void;
  onSend: (text: string, files: File[]) => Promise<{ error?: string }>;
  onStop?: () => void;
  children?: ReactNode;
};

export function Composer({ label, autoFocus, disabled, text, onText, onSend, onStop, children }: ComposerProps) {
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string>();
  const ready = !disabled && (text.trim() !== "" || files.length > 0);
  const attach = (list: FileList) => setFiles((current) => [...current, ...list]);

  // Empty at once, and back with what was written since if it could not be sent.
  async function send() {
    if (!ready) return;
    onText(() => "");
    setFiles([]);
    setError(undefined);
    const result = await onSend(text.trim(), files).catch(() => ({ error: "anvil could not be reached. Your message is still here, so try again." }));
    if (!result.error) return;
    setError(result.error);
    onText((since) => [text, since].filter(Boolean).join("\n\n"));
    setFiles((since) => [...files, ...since]);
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
        className={cn(
          "grid gap-1 rounded-lg bg-card p-2 shadow-raised outline-offset-0 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-ring",
          dragging && "outline-2 outline-ring",
        )}
      >
        {files.length > 0 && (
          <ul className="flex flex-wrap gap-1 p-1">
            {files.map((file, index) => (
              <li key={index} className="flex max-w-full items-center gap-2 rounded-md bg-tint py-1 pr-1 pl-2 text-sm">
                <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setFiles(files.filter((other) => other !== file))}
                  className="rounded-md p-0.5 text-muted-foreground hover:bg-tint-strong hover:text-foreground"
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
          disabled={disabled}
          value={text}
          onChange={({ target: { value } }) => onText(() => value)}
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
          className="field-sizing-content max-h-64 min-h-14 w-full resize-none bg-transparent px-2 pt-1 text-prose outline-none placeholder:text-muted-foreground max-md:min-h-9 max-md:text-heading"
        />
        <div className="flex items-center gap-1">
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
          <Button variant="ghost" aria-label="Attach files" disabled={disabled} onClick={() => picker.current?.click()} className="max-md:min-w-11">
            <Paperclip aria-hidden />
          </Button>
          {children}
          <div className="ml-auto flex gap-2">
            {onStop && (
              <Button onClick={onStop} className="bg-tint-strong hover:bg-hairline">
                <Square aria-hidden />
                Stop
              </Button>
            )}
            <Button variant="primary" disabled={!ready} onClick={() => void send()} className="max-md:min-w-11">
              <ArrowUp aria-hidden />
              <span className="max-md:sr-only">Send</span>
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
