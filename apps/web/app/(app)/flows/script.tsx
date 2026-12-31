"use client";

import { Button } from "@anvil/ui/button";
import { Card, CardTitle } from "@anvil/ui/card";
import { CodeEditor } from "@anvil/ui/code-editor";
import { CodeView } from "@anvil/ui/code-view";
import { Field, Input } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/toggle-group";
import { UndoBar } from "@anvil/ui/undo";
import { Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from "react";
import type { Offered, StartOptions } from "@/lib/recipes/view";
import { every, LOST_READ_MS, post, readSurely } from "../ask";
import { useDraft } from "../drafts";
import { useRuns } from "../run-store";
import { Stale } from "./stale";

const AGAIN_MS = 3_000;

export type Script = { name: string; version: number; source: string };
type Stored = Script & { deleted: boolean };

// Asked for once there is a path, and again until it is there.
export function useLoaded<Found>(path: string | false) {
  const [found, setFound] = useState<Found>();
  // Null is an answer without what was asked for, as from a run that anvil is still storing.
  const [last, setLast] = useState<"failed" | "missing">();
  const load = useCallback(async () => {
    if (!path) return;
    const answer = await readSurely<Found>(path, LOST_READ_MS);
    if (answer?.data) setFound(answer.data);
    setLast(answer ? "missing" : "failed");
    return answer?.data;
  }, [path]);
  const missing = !found;
  useEffect(() => void (missing && Promise.resolve().then(load)), [missing, load]);
  useEffect(() => (missing && last ? every(AGAIN_MS, load) : undefined), [missing, last, load]);
  return { found, setFound, failed: missing && last === "failed", load };
}

type LoadedProps<Found> = { found?: Found; failed: boolean; load: () => Promise<unknown>; what: string; children: (found: Found) => ReactNode };

export function Loaded<Found>({ found, failed, load, what, children }: LoadedProps<Found>) {
  if (found) return children(found);
  return failed ? <Stale empty onRetry={() => void load()} /> : <p role="status" className="text-sm text-muted-foreground">Loading {what}</p>;
}

const save = (projectId: string | null, name: string, baseVersion: number | null, source: string) =>
  post<{ id: string; version: number }>("/api/recipes/stored", { action: "save", projectId, name, baseVersion, source });

// Its lines stay as they are, so that a wide one scrolls inside and not the page.
function Editor({ value, busy, onChange }: { value: string; busy: boolean; onChange: (value: string) => void }) {
  return (
    <Field label="Script">
      <CodeEditor
        required
        readOnly={busy}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="max-h-[70dvh] min-h-64 min-w-0 touch:min-h-64"
      />
    </Field>
  );
}

const NotSaved = ({ children }: { children: string }) => (
  <Notice kind="error" title="It was not saved">
    <p className="whitespace-pre-wrap">{children}</p>
  </Notice>
);

type Draft = { base: number; source: string };
export type Deleted = { recipe: Offered; undo: () => ReturnType<typeof save> };

export function ScriptOf({ recipe, onDeleted }: { recipe: Offered; onDeleted: (deleted: Deleted) => void }) {
  const { loadOptions } = useRuns();
  const { found: latest, setFound, load, failed } = useLoaded<Stored>(`/api/recipes/stored/${recipe.id}`);
  // Kept with the version it was made from, so that it is known later if somebody saved another one meanwhile.
  const [text, setText] = useDraft(`script ${recipe.id}`);
  const draft = text ? (JSON.parse(text) as Draft) : null;
  const [opened, setOpened] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [done, setDone] = useState<{ text: string; undo?: () => void } | null>(null);
  const { projectId, name } = recipe;

  async function keep(from: Stored, source: string) {
    setBusy(true);
    setError(undefined);
    // It starts from the version that is on the screen. One that nobody saw yet is refused, and shows after that.
    const result = await save(projectId, name, from.deleted ? null : from.version, source);
    if ("error" in result) {
      const now = await load();
      setError(now && (now.version !== from.version || now.deleted !== from.deleted) ? undefined : result.error);
    } else {
      setFound({ ...from, deleted: false, version: result.data.version, source });
      setText(() => "");
      setOpened(false);
      setDone({ text: `Saved as version ${result.data.version}` });
      void loadOptions();
    }
    setBusy(false);
  }

  async function remove({ source }: Stored) {
    setBusy(true);
    setError(undefined);
    const result = await post("/api/recipes/stored", { action: "delete", id: recipe.id });
    // The second try of one that worked says that there is nothing to delete.
    if ("error" in result && !(await load())?.deleted) {
      setError(result.error);
      return setBusy(false);
    }
    onDeleted({ recipe, undo: () => save(projectId, name, null, source) });
  }

  return (
    <div className="grid gap-4 border-t pt-4 *:min-w-0">
      <Loaded found={latest} failed={failed} load={load} what="the script">
        {(stored) => {
          const { version, source, deleted } = stored;
          const newer = draft !== null && (draft.base !== version || deleted);
          if (!draft && !opened) {
            return (
              <>
                <CodeView {...stored} language="js" />
                {error && <Notice kind="error" title="It was not deleted"><p>{error}</p></Notice>}
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() => {
                      setOpened(true);
                      setError(undefined);
                      setDone(null);
                    }}
                  >
                    <Pencil aria-hidden />
                    Edit
                  </Button>
                  <Button variant="ghost" disabled={busy} aria-label={`Delete: ${recipe.title}`} onClick={() => void remove(stored)}>
                    <Trash2 aria-hidden />
                    {busy ? "Deleting" : "Delete"}
                  </Button>
                </div>
              </>
            );
          }
          return (
            <form
              className="grid gap-4 *:min-w-0"
              onSubmit={(event) => {
                event.preventDefault();
                void keep(stored, draft?.source ?? source);
              }}
            >
              <Editor
                value={draft?.source ?? source}
                busy={busy}
                onChange={(next) => {
                  setOpened(true);
                  setText(() => (next === source && !newer ? "" : JSON.stringify({ base: draft?.base ?? version, source: next })));
                }}
              />
              {newer && (
                <Notice kind="error" title={deleted ? "It was deleted after you began" : `Version ${version} was saved after you began with version ${draft.base}`}>
                  <p>What you wrote is not saved, and it is still here.</p>
                  <p>{deleted ? "Saving it brings the flow back." : `Below is version ${version}. Put what you want to keep of it into yours before you save.`}</p>
                </Notice>
              )}
              {error && <NotSaved>{error}</NotSaved>}
              <p className="text-sm text-muted-foreground">
                {projectId ? "Only this project uses it." : "Every project uses it."} Runs that already started keep their version.
              </p>
              <div className="flex flex-wrap gap-2">
                <Button type="submit" variant="primary" disabled={busy || !draft}>
                  <Save aria-hidden />
                  {busy ? "Saving" : `Save as version ${version + 1}`}
                </Button>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setText(() => "");
                    setOpened(false);
                    setError(undefined);
                    setDone(draft && { text: "Changes discarded", undo: () => { setText(() => text); setDone(null); } });
                  }}
                >
                  <X aria-hidden />
                  {draft ? "Discard changes" : "Stop editing"}
                </Button>
              </div>
              {newer && !deleted && <CodeView {...stored} language="js" />}
            </form>
          );
        }}
      </Loaded>
      <UndoBar done={done} />
    </div>
  );
}

// Works as it is, so that a first flow is one with other words.
const EXAMPLE = `export default {
  title: "Look for mistakes",
  description: "One thread looks at a part of the project and says what is wrong. It changes nothing.",
  asked: ({ topic }) => topic,
  inputs: {
    topic: { type: "text", title: "What to look at", long: true },
  },
  steps: [{ names: { "look/look": "Look for mistakes" } }],
  jobs: {
    look: {
      run: ({ input, thread }) =>
        thread("look", { access: "read", prompt: "Look for mistakes in this, change nothing, and say what you found: " + input.topic }),
    },
  },
};
`;

type Beginning = { name: string; general: boolean; source: string };

type NewFlowProps = { project: StartOptions["projects"][number]; recipes: Offered[]; onClose: () => void; onCreated: (id: string, name: string) => void };

export function NewFlow({ project, recipes, onClose, onCreated }: NewFlowProps) {
  const { loadOptions } = useRuns();
  const [text, setText] = useDraft("script new");
  const { name, general, source }: Beginning = text ? JSON.parse(text) : { name: "", general: false, source: EXAMPLE };
  const change = (next: Partial<Beginning>) => setText(() => JSON.stringify({ name, general, source, ...next }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const projectId = general ? null : project.id;
  const taken = !busy && recipes.some((recipe) => recipe.name === name.trim() && recipe.projectId === projectId);

  async function create(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    const result = await save(projectId, name.trim(), null, source);
    // Also after an error, which can come from a flow with this name that is not in the list yet.
    await loadOptions();
    if ("error" in result) {
      setError(result.error);
      return setBusy(false);
    }
    setText(() => "");
    onCreated(result.data.id, name.trim());
  }

  return (
    <Card aria-label="New flow">
      <CardTitle>New flow</CardTitle>
      <form onSubmit={(event) => void create(event)} className="grid gap-4 *:min-w-0">
        <Field label="Name">
          <Input required readOnly={busy} autoCapitalize="off" autoComplete="off" placeholder="look-for-mistakes" value={name} onChange={(event) => change({ name: event.target.value })} />
        </Field>
        <div className="grid gap-1.5 text-sm font-medium">
          <span>Who can use it</span>
          <ToggleGroup type="single" aria-label="Who can use it" disabled={busy} value={general ? "every" : "one"} onValueChange={(next) => next && change({ general: next === "every" })}>
            <ToggleGroupItem value="one">{project.name}</ToggleGroupItem>
            <ToggleGroupItem value="every">Every project</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <Editor value={source} busy={busy} onChange={(next) => change({ source: next })} />
        {taken ? (
          <Notice kind="error" title={`There is a flow named ${name.trim()} already`}>
            <p>Choose another name, or edit the script of that one.</p>
          </Notice>
        ) : (
          error && <NotSaved>{error}</NotSaved>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="primary" disabled={busy || taken}>
            <Plus aria-hidden />
            {busy ? "Creating" : "Create flow"}
          </Button>
          <Button variant="ghost" onClick={onClose}>
            <X aria-hidden />
            Close
          </Button>
        </div>
      </form>
    </Card>
  );
}
