"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { Choice } from "@anvil/ui/choice";
import { Input } from "@anvil/ui/components/ui/input";
import { Textarea } from "@anvil/ui/components/ui/textarea";
import { Field } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { SwitchField } from "@anvil/ui/switch-field";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/components/ui/toggle-group";
import { UndoBar } from "@anvil/ui/undo";
import { Eye, Pencil, Plus, Save, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import type { ComparedSection } from "@/lib/plans/compare";
import type { Preview, Saved } from "@/lib/plans/edit";
import type { PlanError } from "@anvil/server/plans/index";
import type { Remark } from "@anvil/server/plans/threads";
import { layoutByPlanType, layoutNames, type PlanType } from "@anvil/server/plans/spec";
import { post } from "../ask";
import { useDraft } from "../drafts";
import { AppLink, useGoing } from "../going";
import { useThreads } from "../thread-store";
import { draftOf, emptyForm, placeOf, type PlanForm } from "./form";
import { PlanSteps } from "./plan-steps";
import { PlanView } from "./plan-view";

// Long enough not to ask at every key.
const PAUSE_MS = 500;
// Nobody asked for anything yet.
const NO_REMARKS: Remark[] = [];

type Existing = { id: string; version: number; latest: number; form: PlanForm };
type Props = {
  // For a new plan, the projects it can be for.
  projects?: { id: string; name: string }[];
  plan?: Existing;
};

// What was written, with the plan it is for. `base` is the version that the next one replaces.
type Draft = { id: string; base: number | null; projectId: string; form: PlanForm };

const types = Object.keys(layoutByPlanType) as PlanType[];
const wordsOf = (type: string) => `${type[0].toUpperCase()}${type.slice(1).replace("-", " ")}`;

function usePreview(plan: ReturnType<typeof draftOf>) {
  const text = JSON.stringify(plan);
  const [found, setFound] = useState<{ text: string; sections?: ComparedSection[]; errors: PlanError[]; failed?: string }>();
  useEffect(() => {
    let open = true;
    const timer = setTimeout(async () => {
      const answer = await post<Preview>("/api/plans/preview", { plan: JSON.parse(text) });
      if (!open) return;
      setFound((before) => {
        if ("error" in answer) return { text, sections: before?.sections, errors: [], failed: answer.error };
        if ("sections" in answer.data) return { text, sections: answer.data.sections, errors: [] };
        // What was there before stays, so that the preview does not blink while somebody writes.
        return { text, sections: before?.sections, errors: answer.data.errors };
      });
    }, PAUSE_MS);
    return () => {
      open = false;
      clearTimeout(timer);
    };
  }, [text]);
  return { ...found, errors: found?.errors ?? [], fresh: found?.text === text };
}

type Row = Record<string, string | null>;

function Rows<Item extends Row>({ title, one, empty, items, fresh, onChange, children }: {
  title: string;
  one: string;
  empty: string;
  items: Item[];
  fresh: Item;
  onChange: (items: Item[]) => void;
  children: (item: Item, index: number, change: (next: Partial<Item>) => void) => ReactNode;
}) {
  return (
    <section aria-label={title} className="grid gap-4 *:min-w-0">
      <h2>{title}</h2>
      {items.length === 0 && <p className="text-sm text-muted-foreground">{empty}</p>}
      {items.map((item, index) => (
        <Card key={index} aria-label={`${one} ${index + 1}`}>
          <CardHeader>
            <h3>
              {one} {index + 1}
            </h3>
            <Button variant="ghost" aria-label={`Remove ${one} ${index + 1}`} onClick={() => onChange(items.filter((_, at) => at !== index))} className="touch:min-w-11">
              <Trash2 aria-hidden />
            </Button>
          </CardHeader>
          {children(item, index, (next) => onChange(items.map((other, at) => (at === index ? { ...other, ...next } : other))))}
        </Card>
      ))}
      <Button variant="secondary" className="justify-self-start" onClick={() => onChange([...items, fresh])}>
        <Plus aria-hidden />
        Add a {one.toLowerCase()}
      </Button>
    </section>
  );
}

function Shown({ sections, errors, fresh, failed }: ReturnType<typeof usePreview>) {
  return (
    <>
      <div role="status" className="grid gap-3 text-sm empty:hidden">
        {failed && <Notice kind="warning" title="The preview could not be drawn"><p>{failed}</p></Notice>}
        {errors.length > 0 && (
          <Notice kind="info" title={`${errors.length} ${errors.length === 1 ? "thing" : "things"} to finish before it can be saved`}>
            <ul className="grid gap-1">
              {errors.map((error) => (
                <li key={`${error.path} ${error.message}`}>
                  {placeOf(error)}: {error.message}
                </li>
              ))}
            </ul>
            {sections && <p>Below is the plan as it was before that.</p>}
          </Notice>
        )}
        {!fresh && !sections && errors.length === 0 && <p className="text-muted-foreground">Drawing the plan</p>}
      </div>
      {sections && <PlanView sections={sections} remarks={NO_REMARKS} />}
    </>
  );
}

export function PlanEditor({ projects = [], plan }: Props) {
  const { go } = useGoing();
  const { threads } = useThreads();
  const [text, setText] = useDraft(!plan ? "plan new" : plan.version === plan.latest ? `plan ${plan.id}` : `plan ${plan.id} from ${plan.version}`);
  const [view, setView] = useState<"write" | "preview">("write");
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string>();
  const [newer, setNewer] = useState<number>();
  const [refused, setRefused] = useState<{ form: PlanForm; errors: PlanError[] }>();
  const [saving, setSaving] = useState<Draft>();
  const [done, setDone] = useState<{ text: string; undo: () => void } | null>(null);

  const written = useMemo(() => (text ? (JSON.parse(text) as Draft) : null), [text]);
  const untouched: Draft = { id: plan?.id ?? "", base: plan?.latest ?? null, projectId: projects[0]?.id ?? "", form: plan?.form ?? emptyForm };
  const draft = saving ?? written ?? untouched;
  const { form } = draft;
  const content = draftOf(form);
  const preview = usePreview(content);
  // What saving found counts as soon as it is there. The preview tells the rest, as somebody writes on.
  const errors = refused?.form === form ? refused.errors : preview.errors;

  // Somebody else can save a version while this one is written. `newer` is what anvil answered, and the rest is known before.
  const latest = Math.max(newer ?? 0, plan?.latest ?? 0);
  const behind = draft.base !== null || newer ? latest > (draft.base ?? 0) : false;
  const next = Math.max(latest, draft.base ?? 0) + 1;
  const thread = plan && threads.find(({ id }) => id === plan.id);
  const works = thread?.state === "queued" || thread?.state === "running";

  // A name of its own from the first word on, so that saving twice makes one plan.
  const change = (changes: Partial<Draft>) => {
    setDone(null);
    setText(() => JSON.stringify({ ...draft, id: draft.id || `thr_${crypto.randomUUID().replaceAll("-", "")}`, ...changes }));
  };
  const write = (changes: Partial<PlanForm>) => change({ form: { ...form, ...changes } });
  // `steps=` is only for what is said about all the steps.
  const errorAt = (path: string) => {
    if (!tried) return undefined;
    const found = errors.find((item) => (path.endsWith("=") ? item.path === path.slice(0, -1) : item.path === path || item.path.startsWith(`${path}.`)));
    return found?.message;
  };

  async function save(event: FormEvent) {
    event.preventDefault();
    setTried(true);
    setError(undefined);
    const mine = { ...draft, base: behind ? latest : draft.base };
    if (!mine.id) return;
    setSaving(mine);
    const answer = await post<Saved>("/api/plans", { id: mine.id, base: mine.base, projectId: mine.projectId || null, plan: content });
    if ("error" in answer) setError(answer.error);
    else if ("version" in answer.data) {
      // What is on the screen stays there until the page of the plan is.
      setText(() => "");
      return go(`/plans/${mine.id}`);
    } else if ("newer" in answer.data) setNewer(answer.data.newer);
    else setRefused({ form: mine.form, errors: answer.data.errors });
    setSaving(undefined);
  }

  return (
    <form data-wide onSubmit={save} className="grid gap-6 *:min-w-0">
      <ToggleGroup aria-label="What to show" deselectable={false} value={[view]} onValueChange={([next]) => setView(next)} className="xl:hidden">
        <ToggleGroupItem value="write">
          <Pencil aria-hidden />
          Write
        </ToggleGroupItem>
        <ToggleGroupItem value="preview">
          <Eye aria-hidden />
          Preview
        </ToggleGroupItem>
      </ToggleGroup>
      <div className="grid gap-8 *:min-w-0 xl:grid-cols-2 xl:items-start">
        <fieldset disabled={saving !== undefined} className={`grid gap-8 *:min-w-0 ${view === "write" ? "" : "max-xl:hidden"}`}>
          <legend className="sr-only">The plan</legend>
          {works && (
            <Notice kind="warning" title="The thread of this plan is working">
              <p>Saving a new version stops that work. It goes on once you approve the new version.</p>
            </Notice>
          )}
          <Card aria-label="What it is">
            <Field label="Title" error={errorAt("title")}>
              <Input value={form.title} onChange={(event) => write({ title: event.target.value })} />
            </Field>
            <div className="flex flex-wrap gap-4">
              {!plan && (
                <div className="grid justify-items-start gap-1.5 text-sm font-medium">
                  <span>Project</span>
                  <Choice
                    label="Project"
                    value={draft.projectId}
                    onChange={(projectId) => change({ projectId })}
                    options={[...projects.map(({ id, name }) => ({ value: id, label: name })), { value: "", label: "No project" }]}
                    className="max-w-full bg-muted text-foreground"
                  />
                </div>
              )}
              <div className="grid justify-items-start gap-1.5 text-sm font-medium">
                <span>Type</span>
                <Choice
                  label="Type"
                  value={form.plan_type}
                  onChange={(type) => write({ plan_type: type as PlanType })}
                  options={types.map((type) => ({ value: type, label: wordsOf(type) }))}
                  className="max-w-full bg-muted text-foreground"
                />
              </div>
            </div>
            <Field label="Goal" note="one sentence" error={errorAt("goal.summary")}>
              <Textarea value={form.goal.summary} onChange={(event) => write({ goal: { ...form.goal, summary: event.target.value } })} />
            </Field>
            <Field label="Out of scope" note="one sentence" error={errorAt("goal.out_of_scope")}>
              <Textarea value={form.goal.out_of_scope} onChange={(event) => write({ goal: { ...form.goal, out_of_scope: event.target.value } })} />
            </Field>
          </Card>
          <PlanSteps steps={form.steps} draft={content} onChange={(steps) => write({ steps })} errorAt={errorAt} />
          <Rows
            title="Risks"
            one="Risk"
            empty="What can go wrong, and how to undo it."
            items={form.risks}
            fresh={{ risk: "", way_back: "" }}
            onChange={(risks) => write({ risks })}
          >
            {({ risk, way_back }, index, set) => (
              <>
                <Field label="Risk" error={errorAt(`risks.${index}.risk`)}>
                  <Textarea value={risk} onChange={(event) => set({ risk: event.target.value })} />
                </Field>
                {way_back !== null && (
                  <Field label="Way back" error={errorAt(`risks.${index}.way_back`)}>
                    <Textarea value={way_back} onChange={(event) => set({ way_back: event.target.value })} />
                  </Field>
                )}
                <SwitchField checked={way_back !== null} onCheckedChange={(can) => set({ way_back: can ? "" : null })}>
                  It can be undone: {way_back === null ? "No, there is no way back" : "Yes"}
                </SwitchField>
              </>
            )}
          </Rows>
          <Rows
            title="Questions"
            one="Question"
            empty="What is still open, and what you suggest."
            items={form.questions}
            fresh={{ question: "", recommendation: "" }}
            onChange={(questions) => write({ questions })}
          >
            {({ question, recommendation }, index, set) => (
              <>
                <Field label="Question" error={errorAt(`questions.${index}.question`)}>
                  <Textarea value={question} onChange={(event) => set({ question: event.target.value })} />
                </Field>
                <Field label="Recommendation" error={errorAt(`questions.${index}.recommendation`)}>
                  <Textarea value={recommendation} onChange={(event) => set({ recommendation: event.target.value })} />
                </Field>
              </>
            )}
          </Rows>
          <Rows
            title="More sections"
            one="Section"
            empty="Text in Markdown for what does not fit above, with tables, code and Mermaid diagrams."
            items={form.details}
            fresh={{ title: "", text: "" }}
            onChange={(details) => write({ details })}
          >
            {({ title, text: body }, index, set) => (
              <>
                <Field label="Title" error={errorAt(`details.${index}.title`)}>
                  <Input value={title} onChange={(event) => set({ title: event.target.value })} />
                </Field>
                <Field label="Text" note="Markdown" error={errorAt(`details.${index}.text`)}>
                  <Textarea value={body} onChange={(event) => set({ text: event.target.value })} className="max-h-[60dvh] min-h-40" />
                </Field>
              </>
            )}
          </Rows>
          {plan?.form.diagram && (
            <Card aria-label="Diagram">
              <CardTitle>Diagram</CardTitle>
              <SwitchField
                checked={form.diagram !== undefined}
                onCheckedChange={(keep) => write(keep ? { diagram: plan.form.diagram, layout_reason: plan.form.layout_reason } : { diagram: undefined, layout_reason: undefined })}
              >
                Keep the diagram it came with: {form.diagram ? `Yes, ${layoutNames[form.diagram.layout].toLowerCase()}` : "No, anvil draws the steps"}
              </SwitchField>
              {form.diagram && <p className="text-sm text-muted-foreground">It does not follow what you change here.</p>}
              {errorAt("diagram") && <Notice kind="error" title={errorAt("diagram")} />}
              {errorAt("layout_reason") && (
                <Field label="Why this diagram" note="one sentence" error={errorAt("layout_reason")}>
                  <Input value={form.layout_reason ?? ""} onChange={(event) => write({ layout_reason: event.target.value })} />
                </Field>
              )}
            </Card>
          )}
        </fieldset>
        <section
          aria-label="Preview"
          className={`grid gap-4 *:min-w-0 xl:sticky xl:top-4 xl:max-h-[calc(100cqh-2rem)] xl:overflow-y-auto xl:overscroll-contain xl:p-px ${view === "preview" ? "" : "max-xl:hidden"}`}
        >
          <h2 className="max-xl:sr-only">Preview</h2>
          <Shown {...preview} errors={errors} />
        </section>
      </div>
      <div className="grid gap-3">
        {behind && (
          <Notice kind="error" title={`Version ${latest} was saved after you began${draft.base ? ` with version ${draft.base}` : ""}`}>
            <p>What you wrote is not saved, and it is still here. Put what you want to keep of version {latest} into yours before you save.</p>
            <a href={`/plans/${draft.id}?version=${latest}`} target="_blank" rel="noreferrer" className="target">
              Read version {latest}
            </a>
          </Notice>
        )}
        {error && (
          <Notice kind="error" title="It was not saved">
            <p>{error}</p>
          </Notice>
        )}
        {tried && errors.length > 0 && (
          <Notice kind="error" title="It is not finished yet">
            <p>
              {placeOf(errors[0])}: {errors[0].message}
              {errors.length > 1 && `, and ${errors.length - 1} more. Each one is marked in its place.`}
            </p>
          </Notice>
        )}
        <div className="flex flex-wrap gap-2">
          <Button type="submit" disabled={saving !== undefined || !(written || (plan && plan.version < plan.latest))}>
            <Save aria-hidden />
            {saving ? "Saving" : plan || newer ? `Save as version ${next}` : "Save the plan"}
          </Button>
          {written ? (
            <Button
              variant="ghost"
              disabled={saving !== undefined}
              onClick={() => {
                setText(() => "");
                setTried(false);
                setError(undefined);
                setDone({ text: "Changes discarded", undo: () => { setText(() => text); setDone(null); } });
              }}
            >
              <X aria-hidden />
              Discard changes
            </Button>
          ) : (
            <Button variant="ghost" render={<AppLink href={plan ? `/plans/${plan.id}` : "/plans"} />}>
              <X aria-hidden />
              Stop editing
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {plan ? "Older versions stay as they are. The new one waits for your decision before any work starts." : "Saving starts no work. The plan waits until you approve it, and then runs as a thread or as a flow."}
        </p>
        <UndoBar done={done} />
      </div>
    </form>
  );
}
