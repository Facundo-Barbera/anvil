"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Disclosure } from "@anvil/ui/disclosure";
import { PatchView } from "@anvil/ui/patch-view";
import { RotateCcw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import type { Changes as Found } from "@/lib/recipes/view";
import { LOST_READ_MS, readSurely } from "../ask";

const SHORT = 60;
// A commit never changes, so what it changes is asked once.
const kept = new Map<string, Found | null>();

const words: Record<string, string> = { added: "new file", removed: "deleted", renamed: "renamed" };

export function Changes({ run, commit }: { run: string; commit: string }) {
  const key = `${run} ${commit}`;
  const [found, setFound] = useState<Found | null | undefined>(kept.get(key));
  const [failed, setFailed] = useState(false);

  const look = useCallback(async () => {
    const answer = await readSurely<Found>(`/api/recipes/${encodeURIComponent(run)}/changes`, LOST_READ_MS);
    if (answer) kept.set(key, answer.data);
    setFailed(!answer);
    if (answer) setFound(answer.data);
  }, [run, key]);
  useEffect(() => {
    if (!kept.has(key)) void Promise.resolve().then(look);
  }, [key, look]);

  if (failed) {
    return (
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">The changes could not be loaded.</p>
        <Button variant="secondary" onClick={() => void look()}>
          <RotateCcw aria-hidden />
          Try again
        </Button>
      </div>
    );
  }
  if (found === undefined) return <p role="status" className="text-sm text-muted-foreground">Loading the changes</p>;
  if (!found?.files.length) return null;
  const [added, removed] = [found.files.reduce((sum, file) => sum + file.additions, 0), found.files.reduce((sum, file) => sum + file.deletions, 0)];
  return (
    <section aria-label="Changes" className="grid gap-1 text-sm *:min-w-0">
      <p>
        <strong>
          {found.files.length} {found.files.length === 1 ? "file" : "files"} changed
        </strong>
        , {added} {added === 1 ? "line" : "lines"} added, {removed} removed.{" "}
        <a href={found.url} target="_blank" rel="noreferrer" className="target">
          See it on GitHub
        </a>
      </p>
      {found.files.map(({ filename, status, additions, deletions, patch }) => (
        <Disclosure
          key={filename}
          title={filename}
          defaultOpen={added + removed <= SHORT}
          badge={
            <span className="text-xs text-muted-foreground">
              {words[status] && `${words[status]}, `}+{additions} -{deletions}
            </span>
          }
        >
          {patch ? <PatchView label={`Changes in ${filename}`} patch={patch} /> : <p className="text-muted-foreground">GitHub does not show this file as text.</p>}
        </Disclosure>
      ))}
    </section>
  );
}
