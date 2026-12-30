"use client";

import { ArrowUp, File as FileIcon, Paperclip, Plus, Square, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Button } from "./button";
import { Choice, type Option } from "./choice";
import { cn } from "./cn";
import { Notice } from "./notice";

// Whether a line is longer than the space beside the buttons of a phone held upright. The page is drawn without a draft.
const LETTER = 10;
const BUTTONS = 190;
const overflows = (text: string) =>
  text !== "" && innerWidth < 600 && Math.max(...text.split("\n").map(({ length }) => length)) * LETTER > innerWidth - BUTTONS;

type ComposerProps = {
  label: string;
  placeholder?: string;
  // Who reads the message.
  model: { value: string; options: Option[]; onChange: (value: string) => void };
  autoFocus?: boolean;
  disabled?: boolean;
  text: string;
  onText: (change: (text: string) => string) => void;
  onSend: (text: string, files: File[]) => Promise<{ error?: string }>;
  onStop?: () => void;
  children?: ReactNode;
};

export function Composer({ label, placeholder = label, model, autoFocus, disabled, text, onText, onSend, onStop, children }: ComposerProps) {
  const picker = useRef<HTMLInputElement>(null);
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState<string>();
  const ready = !disabled && (text.trim() !== "" || files.length > 0);
  const pick = () => picker.current?.click();
  // On a phone the text and the buttons share one line until the text needs its own.
  const tall = children !== undefined || overflows(text);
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
          "flex flex-wrap items-center gap-1 rounded-lg bg-card p-2 shadow-raised outline-offset-0 has-[textarea:focus-visible]:outline-2 has-[textarea:focus-visible]:outline-ring phone:items-end phone:gap-y-0 phone:p-1 short:p-0 short:[&_button]:rounded-lg",
          dragging && "outline-2 outline-ring",
        )}
      >
        {files.length > 0 && (
          <ul className="flex basis-full flex-wrap gap-1 p-1 phone:order-first">
            {files.map((file, index) => (
              <li key={index} className="flex max-w-full items-center gap-2 rounded-md bg-tint py-1 pr-1 pl-2 text-sm touch:py-0 touch:pr-0">
                <FileIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="truncate">{file.name}</span>
                <button
                  type="button"
                  aria-label={`Remove ${file.name}`}
                  onClick={() => setFiles(files.filter((other) => other !== file))}
                  className="inline-flex shrink-0 items-center justify-center rounded-md p-0.5 text-muted-foreground hover:bg-tint-strong hover:text-foreground touch:size-11"
                >
                  <X aria-hidden className="size-4" />
                </button>
              </li>
            ))}
          </ul>
        )}
        <textarea
          aria-label={label}
          placeholder={placeholder}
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
            // The keyboard of a phone has no Shift to start a line with, and Send is next to the text.
            if (matchMedia("(pointer: coarse)").matches && !event.ctrlKey && !event.metaKey) return;
            event.preventDefault();
            void send();
          }}
          className={cn(
            "field-sizing-content max-h-64 min-h-14 min-w-0 basis-full resize-none bg-transparent px-2 pt-1 text-prose outline-none placeholder:text-muted-foreground touch:text-heading phone:max-h-[30dvh] phone:min-h-11 phone:py-2.5 short:max-h-16",
            tall ? "phone:order-first" : "phone:flex-1 phone:basis-0",
          )}
        />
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
        <Button variant="ghost" aria-label="Attach files" disabled={disabled} onClick={pick} className="touch:min-w-11 phone:hidden">
          <Paperclip aria-hidden />
        </Button>
        <Choice
          label="Files and model"
          {...model}
          trigger={<Plus aria-hidden />}
          action={disabled ? undefined : { label: "Attach files", icon: Paperclip, onSelect: pick }}
          className="touch:min-w-11 phone:-order-1 desk:hidden"
        />
        {children}
        <Choice label="Model" {...model} className="phone:hidden" />
        <div className="ml-auto flex gap-2 phone:gap-1">
          {onStop && (
            <Button onClick={onStop} className="bg-tint-strong hover:bg-hairline touch:min-w-11">
              <Square aria-hidden />
              <span className="phone:sr-only">Stop</span>
            </Button>
          )}
          <Button variant="primary" disabled={!ready} onClick={() => void send()} className="touch:min-w-11">
            <ArrowUp aria-hidden />
            <span className="phone:sr-only">Send</span>
          </Button>
        </div>
      </div>
    </div>
  );
}
