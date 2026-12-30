"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

export function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        className="-my-1 inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-tint-strong hover:text-foreground touch:size-11"
        onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
        onBlur={() => setCopied(false)}
      >
        {copied ? <Check aria-hidden className="size-3.5" /> : <Copy aria-hidden className="size-3.5" />}
      </button>
      <span role="status" className="sr-only">
        {copied && "Copied"}
      </span>
    </>
  );
}

export function CopyText({ label, value }: { label: string; value: string }) {
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <span title={value}>{value.length > 17 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value}</span>
      <CopyButton label={label} value={value} />
    </span>
  );
}
