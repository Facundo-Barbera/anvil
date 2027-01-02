"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Card, CardHeader } from "@anvil/ui/card";
import { Input } from "@anvil/ui/components/ui/input";
import { Textarea } from "@anvil/ui/components/ui/textarea";
import { Field, FieldError } from "@anvil/ui/field";
import { SwitchField } from "@anvil/ui/switch-field";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/components/ui/toggle-group";
import { ArrowDown, ArrowUp, Check, Plus, Trash2 } from "lucide-react";
import type { PlanDraft } from "@anvil/server/plans/index";
import { flowInWords, wavesOf } from "@anvil/server/plans/streams";
import { newStep, type FormStep } from "./form";

type Props = {
  steps: FormStep[];
  draft: PlanDraft;
  onChange: (steps: FormStep[]) => void;
  errorAt: (path: string) => string | undefined;
};

function orderOf(draft: PlanDraft) {
  try {
    // A flow leaves out what makes a circle, and here the person who made it has to know.
    wavesOf(draft.steps.map((step, index) => ({ ...step, number: index + 1, needs: step.after ?? [] })));
    return flowInWords({ steps: draft.steps });
  } catch {
    return null;
  }
}

type StepProps = {
  step: FormStep;
  index: number;
  steps: FormStep[];
  onChange: (step: FormStep) => void;
  onMove: (by: 1 | -1) => void;
  onRemove: () => void;
  errorAt: Props["errorAt"];
};

function Step({ step, index, steps, onChange, onMove, onRemove, errorAt }: StepProps) {
  const { key, title, changes, check, after, simple, decision } = step;
  const name = `Step ${index + 1}`;
  const at = (field: string) => errorAt(`steps.${index}.${field}`);
  const others = steps.filter((other) => other.key !== key);
  return (
    <Card aria-label={name}>
      <CardHeader>
        <h3>{name}</h3>
        <div className="flex gap-1">
          <Button variant="ghost" aria-label={`Move ${name} up`} disabled={index === 0} onClick={() => onMove(-1)} className="touch:min-w-11">
            <ArrowUp aria-hidden />
          </Button>
          <Button variant="ghost" aria-label={`Move ${name} down`} disabled={index === steps.length - 1} onClick={() => onMove(1)} className="touch:min-w-11">
            <ArrowDown aria-hidden />
          </Button>
          <Button variant="ghost" aria-label={`Remove ${name}`} disabled={steps.length === 1} onClick={onRemove} className="touch:min-w-11">
            <Trash2 aria-hidden />
          </Button>
        </div>
      </CardHeader>
      <Field label="Title" error={at("title")}>
        <Input value={title} onChange={(event) => onChange({ ...step, title: event.target.value })} />
      </Field>
      <div className="grid gap-1.5">
        {changes !== null && (
          <Field label="What it changes" error={at("changes")}>
            <Textarea value={changes} onChange={(event) => onChange({ ...step, changes: event.target.value })} />
          </Field>
        )}
        <SwitchField checked={changes === null} onCheckedChange={(only) => onChange({ ...step, changes: only ? null : "" })}>
          Only looks or checks: {changes === null ? "Yes, it changes nothing" : "No"}
        </SwitchField>
      </div>
      <Field label="How it is checked" error={at("check")}>
        <Textarea value={check} onChange={(event) => onChange({ ...step, check: event.target.value })} />
      </Field>
      {others.length > 0 && (
        <div className="grid gap-1.5 text-sm">
          <span className="font-medium">Starts after</span>
          <ToggleGroup multiple aria-label={`${name} starts after`} value={after} onValueChange={(next) => onChange({ ...step, after: next })}>
            {others.map((other) => (
              <ToggleGroupItem key={other.key} value={other.key} className="max-w-full">
                {after.includes(other.key) && <Check aria-hidden />}
                <span className="truncate">
                  {steps.indexOf(other) + 1}. {other.title || "No title yet"}
                </span>
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {after.length === 0 && <p className="text-muted-foreground">Nothing chosen: it can start right away.</p>}
          {at("after") && <FieldError>{at("after")}</FieldError>}
        </div>
      )}
      <div className="grid justify-items-start gap-1.5">
        <SwitchField checked={simple} onCheckedChange={(next) => onChange({ ...step, simple: next })}>
          Small work, for a smaller model: {simple ? "Yes" : "No"}
        </SwitchField>
        <SwitchField checked={decision !== null} onCheckedChange={(asks) => onChange({ ...step, decision: asks ? { question: "", choices: ["", ""] } : null })}>
          A flow asks you before this step: {decision ? "Yes" : "No"}
        </SwitchField>
      </div>
      {decision && (
        <div className="grid gap-4 border-l-2 border-accent pl-4">
          <Field label="What you decide" error={at("owner_decides.question")}>
            <Input value={decision.question} onChange={(event) => onChange({ ...step, decision: { ...decision, question: event.target.value } })} />
          </Field>
          <Field label="Your choices" note="one on each line" error={at("owner_decides.choices")}>
            <Textarea
              value={decision.choices.join("\n")}
              onChange={(event) => onChange({ ...step, decision: { ...decision, choices: event.target.value.split("\n") } })}
            />
          </Field>
        </div>
      )}
    </Card>
  );
}

export function PlanSteps({ steps, draft, onChange, errorAt }: Props) {
  const order = orderOf(draft);
  const whole = errorAt("steps=");
  function move(index: number, by: 1 | -1) {
    const next = [...steps];
    [next[index], next[index + by]] = [next[index + by], next[index]];
    onChange(next);
  }
  return (
    <section aria-label="Work streams and steps" className="grid gap-4 *:min-w-0">
      <div className="grid gap-1">
        <h2>Work streams and steps</h2>
        <p className="text-sm text-muted-foreground">In a flow each step is a stream with a thread of its own, and those that do not wait for each other run at the same time.</p>
        <p role="status" className="text-sm">
          {order ?? "These steps wait for each other in a circle. Change what one of them starts after."}
        </p>
        {whole && <FieldError>{whole}</FieldError>}
      </div>
      {steps.map((step, index) => (
        <Step
          key={step.key}
          step={step}
          index={index}
          steps={steps}
          errorAt={errorAt}
          onChange={(next) => onChange(steps.map((item) => (item.key === step.key ? next : item)))}
          onMove={(by) => move(index, by)}
          onRemove={() => onChange(steps.filter(({ key }) => key !== step.key).map((item) => ({ ...item, after: item.after.filter((key) => key !== step.key) })))}
        />
      ))}
      <Button variant="secondary" className="justify-self-start" onClick={() => onChange([...steps, newStep(steps.slice(-1).map(({ key }) => key))])}>
        <Plus aria-hidden />
        Add a step
      </Button>
    </section>
  );
}
