"use client";

import type { Agent, ModelChoice as Chosen } from "@anvil/protocol";
import { Button } from "@anvil/ui/button";
import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { Choice } from "@anvil/ui/choice";
import { Disclosure } from "@anvil/ui/disclosure";
import { EmptyState } from "@anvil/ui/empty-state";
import { Field, Input, Textarea } from "@anvil/ui/field";
import { Notice } from "@anvil/ui/notice";
import { StatusBadge } from "@anvil/ui/status-badge";
import { ToggleGroup, ToggleGroupItem } from "@anvil/ui/toggle-group";
import { UndoBar } from "@anvil/ui/undo";
import { Check, ChevronDown, Code, Minus, Play, Plus, Power, PowerOff, X } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { accountOf } from "@/lib/claude/account-of";
import type { InputField, Offered, StartOptions } from "@/lib/recipes/view";
import { AddProject } from "../add-project";
import { AgentChoice, offeredOn, OpenCodeModel } from "../agent-choice";
import { ClaudeChoice } from "../claude-choice";
import { ModelChoice, usable } from "../model-choice";
import { every } from "../ask";
import { useGoing } from "../going";
import { useRuns, type Values } from "../run-store";
import { NewFlow, ScriptOf, type Deleted } from "./script";
import { Stale } from "../stale";

const AGAIN_MS = 3_000;

type Project = StartOptions["projects"][number];

const listOf = (value: unknown) => (Array.isArray(value) && value.length ? value.map(String) : [""]);

type ControlProps = { field: InputField; value: unknown; onChange: (value: unknown) => void };

function List({ field: { title, long, example, required }, value, onChange }: ControlProps) {
  const items = listOf(value);
  const Control = long ? Textarea : Input;
  const change = (index: number, text: string) => onChange(items.map((item, at) => (at === index ? text : item)));
  return (
    <fieldset className="grid gap-3">
      <legend className="sr-only">{title}</legend>
      {items.map((item, index) => {
        const name = items.length > 1 || long ? `${title} ${index + 1}` : title;
        return (
          <div key={index} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Field label={name}>
                <Control required={required} placeholder={example} value={item} onChange={(event) => change(index, event.target.value)} />
              </Field>
            </div>
            {items.length > 1 && (
              <Button variant="ghost" aria-label={`Remove ${name}`} className="touch:min-w-11" onClick={() => onChange(items.filter((_, at) => at !== index))}>
                <X aria-hidden />
              </Button>
            )}
          </div>
        );
      })}
      <Button className="justify-self-start" onClick={() => onChange([...items, ""])}>
        <Plus aria-hidden />
        Add another
      </Button>
    </fieldset>
  );
}

function Control(props: ControlProps) {
  const { field, value, onChange } = props;
  const { kind, title, options, long, required, example } = field;
  if (kind === "list") return <List {...props} />;
  if (kind === "choice") {
    return (
      <div className="grid justify-items-start gap-1.5 text-sm font-medium">
        <span>{title}</span>
        <Choice label={title} options={options} value={String(value)} onChange={onChange} className="bg-tint text-foreground" />
      </div>
    );
  }
  if (kind === "switch") {
    return (
      <div className="grid gap-1.5 text-sm font-medium">
        <span>{title}</span>
        <ToggleGroup type="single" aria-label={title} value={value ? "yes" : "no"} onValueChange={(next) => next && onChange(next === "yes")}>
          <ToggleGroupItem value="yes">Yes</ToggleGroupItem>
          <ToggleGroupItem value="no">No</ToggleGroupItem>
        </ToggleGroup>
      </div>
    );
  }
  const Text = long ? Textarea : Input;
  const number = kind === "number" ? { type: "number", min: 1, inputMode: "numeric" as const } : {};
  return (
    <Field label={title} note={required || value ? undefined : "optional"}>
      <Text {...number} required={required} placeholder={example} value={String(value ?? "")} onChange={(event) => onChange(event.target.value)} />
    </Field>
  );
}

// Only what was filled in is sent. The recipe knows what the rest is.
function inputsOf(fields: InputField[], valueOf: (field: InputField) => unknown) {
  return Object.fromEntries(
    fields.flatMap((field): [string, unknown][] => {
      const value = valueOf(field);
      if (field.kind === "switch") return [[field.name, Boolean(value)]];
      if (field.kind === "list") {
        const items = listOf(value).map((item) => item.trim()).filter(Boolean);
        return items.length ? [[field.name, items]] : [];
      }
      const text = String(value ?? "").trim();
      return text ? [[field.name, field.kind === "number" ? Number(text) : text]] : [];
    }),
  );
}

const ANOTHER = "";

type StartFormProps = { recipe: Offered; project: Project } & Pick<StartOptions, "pushed" | "accounts" | "offered">;

function StartForm({ recipe, project, pushed, accounts, offered }: StartFormProps) {
  const [agent, setAgent] = useState<Agent>(project.agent);
  const [chosenAccount, setAccount] = useState<string>();
  const [agentModel, setAgentModel] = useState<string | null>(null);
  const [choice, setChoice] = useState<Chosen>();
  const { start, forms, write } = useRuns();
  const { go } = useGoing();
  const key = `${project.id} ${recipe.name}`;
  const values = forms[key] ?? {};
  const change = (next: Values) => write(key, { ...values, ...next });
  const valueOf = ({ name, preset }: InputField) => values[name] ?? project.active[recipe.name]?.[name] ?? preset;

  // A recipe that works with a branch takes it from a thread, so that nobody has to copy a commit.
  const taken = recipe.fields.filter(({ from }) => from && from !== "title");
  const mine = pushed.filter(({ projectId }) => projectId === project.id);
  const branch = recipe.fields.find(({ from }) => from === "branch");
  const picked = branch ? mine.find((item) => item.branch === valueOf(branch)) : undefined;
  const pick = (thread: string) => {
    const found = mine.find((item) => item.thread === thread);
    change(Object.fromEntries(recipe.fields.flatMap(({ name, from }) => (from ? [[name, found?.[from] ?? ""]] : []))));
  };

  const shown = recipe.fields.filter((field) => !taken.includes(field));
  const byHand = picked ? [] : taken.filter(({ required }) => required);
  const needed = [...byHand, ...shown.filter(({ required }) => required)];
  const extra = shown.filter(({ required }) => !required);
  // One that was chosen for the other agent does not count.
  const claudeAccountId = accounts[agent].find(({ id }) => id === chosenAccount)?.id;
  const account = accounts[agent].find(({ id }) => id === claudeAccountId) ?? accountOf(accounts[agent], project.name);
  const savedModel = project.agent === "opencode" ? project.agentModel : null;
  const noCredits = account?.no_usage_credits;
  const control = (field: InputField) => <Control key={field.name} field={field} value={valueOf(field)} onChange={(value) => change({ [field.name]: value })} />;

  function submit(event: FormEvent) {
    event.preventDefault();
    const inputs = inputsOf(recipe.fields, valueOf);
    const [first] = needed.length ? needed.filter(({ from }) => !from || from === "title") : [];
    const said = first && inputs[first.name];
    const asked = Array.isArray(said) ? said.join("\n") : String(said ?? recipe.title);
    const model = noCredits && (choice ?? project.choice).fast ? usable(choice ?? project.choice, noCredits) : choice;
    const uses = agent === "opencode" ? { agent, agent_model: agentModel ?? undefined } : { agent, choice: model };
    go(`/flows/${start({ recipe, projectId: project.id, projectName: project.name, inputs, asked, claudeAccountId, ...uses })}`);
  }

  return (
    <form onSubmit={submit} className="grid gap-4 border-t pt-4 *:min-w-0">
      {taken.length > 0 && mine.length > 0 && (
        <div className="grid justify-items-start gap-1.5 text-sm font-medium">
          <span>Thread with the change</span>
          <Choice
            label="Thread with the change"
            value={picked?.thread ?? ANOTHER}
            onChange={pick}
            options={[...mine.map(({ thread, title }) => ({ value: thread, label: title })), { value: ANOTHER, label: "Another branch" }]}
            className="max-w-full bg-tint text-foreground"
          />
        </div>
      )}
      {needed.map(control)}
      <div className="grid justify-items-start gap-1.5 text-sm font-medium">
        <span>Agent</span>
        <AgentChoice value={agent} onChange={setAgent} className="max-w-full bg-tint text-foreground" />
      </div>
      <div className="grid justify-items-start gap-1.5 text-sm font-medium">
        <span>Model</span>
        {agent === "opencode" ? (
          <OpenCodeModel saved={savedModel} models={offeredOn(offered, account)} value={agentModel ?? savedModel} onChange={setAgentModel} className="max-w-full bg-tint text-foreground" />
        ) : (
          <ModelChoice value={choice ?? project.choice} onChange={setChoice} noCredits={noCredits} className="max-w-full bg-tint text-foreground" />
        )}
        <p className="font-normal text-muted-foreground">For every step whose script names no other one.</p>
      </div>
      {accounts[agent].length > 1 && (
        <div className="grid justify-items-start gap-1.5 text-sm font-medium">
          <span>Account</span>
          <ClaudeChoice agent={agent} accounts={accounts[agent]} project={project.name} value={claudeAccountId} onChange={setAccount} className="max-w-full bg-tint text-foreground" />
        </div>
      )}
      {extra.length > 0 && <Disclosure title="More choices">{extra.map(control)}</Disclosure>}
      <Button type="submit" variant="primary" className="justify-self-start">
        <Play aria-hidden />
        Start
      </Button>
    </form>
  );
}

type Part = "start" | "script";
type CardProps = {
  recipe: Offered;
  project: Project;
  pushed: StartOptions["pushed"];
  accounts: StartOptions["accounts"];
  offered: StartOptions["offered"];
  open: Part | null;
  onOpen: (part: Part | null) => void;
  onDeleted: (deleted: Deleted) => void;
};

function RecipeCard({ recipe, project, pushed, accounts, offered, open, onOpen, onDeleted }: CardProps) {
  const { turn } = useRuns();
  const [error, setError] = useState<string>();
  const on = recipe.name in project.active;
  // Only what starts by itself after another flow is turned on. Every flow can be started.
  const { after } = recipe;

  async function flip() {
    setError(undefined);
    setError((await turn(project.id, recipe.name, !on)).error);
  }

  return (
    <Card aria-label={recipe.title}>
      <div className="grid gap-2">
        <CardHeader>
          <CardTitle>{recipe.title}</CardTitle>
          {after && (
            <StatusBadge icon={on ? Check : Minus} tone={on ? "neutral" : "closed"}>
              {on ? `On for ${project.name}` : `Off for ${project.name}`}
            </StatusBadge>
          )}
        </CardHeader>
        <p className="max-w-[70ch] text-prose text-muted-foreground">{recipe.description}</p>
      </div>
      {error && <Notice kind="error" title={error} />}
      <div className="flex flex-wrap gap-2">
        <Button
          variant={open === "start" ? "soft" : "primary"}
          aria-expanded={open === "start"}
          aria-label={`${open === "start" ? "Close" : "Set up and start"}: ${recipe.title}`}
          onClick={() => onOpen(open === "start" ? null : "start")}
        >
          <ChevronDown aria-hidden className={open === "start" ? "rotate-180" : undefined} />
          {open === "start" ? "Close" : "Set up and start"}
        </Button>
        <Button aria-expanded={open === "script"} aria-label={`${open === "script" ? "Close the script" : "Script"}: ${recipe.title}`} onClick={() => onOpen(open === "script" ? null : "script")}>
          <Code aria-hidden />
          {open === "script" ? "Close" : "Script"}
        </Button>
        {after && (
          <Button variant="ghost" aria-label={`Turn ${on ? "off" : "on"}: ${recipe.title}`} onClick={() => void flip()}>
            {on ? <PowerOff aria-hidden /> : <Power aria-hidden />}
            {on ? "Turn off" : "Turn on"}
          </Button>
        )}
      </div>
      {open === "start" && <StartForm recipe={recipe} project={project} pushed={pushed} accounts={accounts} offered={offered} />}
      {open === "script" && <ScriptOf recipe={recipe} onDeleted={onDeleted} />}
    </Card>
  );
}

export function Start() {
  const { options, stale, loadOptions } = useRuns();
  const [chosen, setChosen] = useState("");
  const [open, setOpen] = useState<{ id: string; part: Part } | null>(null);
  const [adding, setAdding] = useState(false);
  const [creating, setCreating] = useState(false);
  const [done, setDone] = useState<{ text: string; undo?: () => void } | null>(null);
  const failed = stale.options ?? false;
  useEffect(() => void Promise.resolve().then(loadOptions), [loadOptions]);
  // After a failure it is asked again until it works.
  useEffect(() => (failed ? every(AGAIN_MS, loadOptions) : undefined), [failed, loadOptions]);

  if (!options) {
    return failed ? <Stale empty onRetry={() => void loadOptions()} /> : <p role="status" className="text-sm text-muted-foreground">Loading what you can start</p>;
  }
  const project = options.projects.find(({ id }) => id === chosen) ?? options.projects[0];
  const add = (
    <AddProject
      open={project ? adding : undefined}
      onOpenChange={project ? setAdding : undefined}
      onAdded={(id) => {
        setChosen(id);
        void loadOptions();
      }}
    />
  );
  if (!project) {
    return (
      <EmptyState title="No project yet" description="A flow works on the repository of a project. Add one to start.">
        {add}
      </EmptyState>
    );
  }

  async function deleted({ recipe, undo }: Deleted) {
    // Gone from the list first, so that its card does not come back for a moment.
    await loadOptions();
    setOpen(null);
    const bringBack = async () => {
      setDone({ text: `Bringing “${recipe.title}” back` });
      const result = await undo();
      await loadOptions();
      if ("error" in result) return setDone({ text: `“${recipe.title}” did not come back. ${result.error}`, undo: () => void bringBack() });
      setDone({ text: `“${recipe.title}” is back.${recipe.after ? " It does not start by itself until you turn it on again." : ""}` });
    };
    setDone({ text: `“${recipe.title}” is deleted. Its runs stay.`, undo: () => void bringBack() });
  }

  return (
    <div className="grid gap-4 *:min-w-0">
      {failed && <Stale empty={false} onRetry={() => void loadOptions()} />}
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium">Project</span>
        <Choice
          label="Project"
          value={project.id}
          onChange={setChosen}
          options={options.projects.map(({ id, name }) => ({ value: id, label: name }))}
          action={{ label: "Add project", icon: Plus, onSelect: () => setAdding(true) }}
          className="bg-tint text-foreground"
        />
        <Button aria-expanded={creating} onClick={() => setCreating(!creating)} className="ml-auto">
          <Plus aria-hidden />
          New flow
        </Button>
      </div>
      {add}
      {creating && (
        <NewFlow
          project={project}
          recipes={options.recipes}
          onClose={() => setCreating(false)}
          onCreated={(id, name) => {
            setCreating(false);
            setOpen({ id, part: "start" });
            setDone({ text: `${name} is saved. It is in the list, ready to start.` });
          }}
        />
      )}
      {options.recipes.filter(({ id }) => project.recipes.includes(id)).map((recipe) => (
        <RecipeCard
          key={recipe.id}
          recipe={recipe}
          project={project}
          pushed={options.pushed}
          accounts={options.accounts}
          offered={options.offered}
          open={open?.id === recipe.id ? open.part : null}
          onOpen={(part) => setOpen(part && { id: recipe.id, part })}
          onDeleted={(gone) => void deleted(gone)}
        />
      ))}
      <UndoBar done={done} className="sticky bottom-4 z-10" />
    </div>
  );
}
