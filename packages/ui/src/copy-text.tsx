"use client";

import { Check, Copy } from "lucide-react";
import { useState } from "react";
import { Button } from "./components/ui/button";

export function CopyButton({ label, value }: { label: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label={`Copy ${label}`}
        className="-my-1"
        onClick={() => void navigator.clipboard.writeText(value).then(() => setCopied(true))}
        onBlur={() => setCopied(false)}
      >
        {copied ? <Check aria-hidden /> : <Copy aria-hidden />}
      </Button>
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
