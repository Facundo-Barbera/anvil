"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";

export function CopyText({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <span className="inline-flex items-center gap-1 whitespace-nowrap">
      <span title={value}>{value.length > 17 ? `${value.slice(0, 10)}…${value.slice(-6)}` : value}</span>
      <button
        type="button"
        aria-label={`Copy ${label}`}
        className="-my-1 inline-flex size-6 items-center justify-center rounded-md hover:bg-accent"
        onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
        onBlur={() => setCopied(false)}
      >
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
      </button>
      <span role="status" className="sr-only">
        {copied && "Copied"}
      </span>
    </span>
  );
}
