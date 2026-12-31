import { createHash } from "node:crypto";
import { icons, iconNames } from "./icons";
import { drawArchitecture } from "./layouts/architecture";
import { drawDependencyGraph } from "./layouts/dependency-graph";
import { drawTimeline } from "./layouts/timeline";
import { layoutByPlanType, layoutNames, type Diagram, type PlanSpec } from "./spec";
import { diagramStyles, styles } from "./styles";
import type { Drawing } from "./svg";
import { endSentence, escapeHtml } from "./text";

export const layoutQuestions = {
  "dependency-graph": "What blocks what?",
  timeline: "When can we still go back?",
  architecture: "What is added, and what talks to it?",
} as const satisfies Record<Diagram["layout"], string>;

const policy = [
  "default-src 'none'",
  `style-src 'sha256-${createHash("sha256").update(styles).digest("base64")}'`,
  "base-uri 'none'",
  "form-action 'none'",
].join("; ");

const draw = (diagram: Diagram, describedBy: string): Drawing => {
  switch (diagram.layout) {
    case "dependency-graph":
      return drawDependencyGraph(diagram, describedBy);
    case "timeline":
      return drawTimeline(diagram, describedBy);
    case "architecture":
      return drawArchitecture(diagram, describedBy);
  }
};

export const describeDiagram = (diagram: Diagram) => draw(diagram, "").description;

const definitions = (diagrams: Diagram[]) => {
  const used = new Set(diagrams.flatMap((diagram) => (diagram.layout === "architecture" ? diagram.nodes.map((node) => node.icon) : [])));
  const symbols = iconNames
    .filter((name) => used.has(name))
    .map((name) => `<symbol id="icon-${name}" viewBox="0 0 24 24"><g class="glyph">${icons[name]}</g></symbol>`);
  return `<svg width="0" height="0" class="defs" aria-hidden="true"><defs>${symbols.join("")}<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0 10 5 0 10z" class="mark"/></marker><pattern id="hatch" width="7" height="7" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><path d="M0 0V7" class="stripe"/></pattern><pattern id="dots" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1.2" class="speck"/></pattern></defs></svg>`;
};

const fact = (name: string, value: string) => `<div><dt>${name}</dt><dd>${value}</dd></div>`;

const section = (id: string, title: string, body: string) => `<section id="${id}"><h2>${title}</h2>${body}</section>`;

const list = <T>(id: string, items: T[], empty: string, render: (item: T) => string) =>
  items.length ? `<ol>${items.map((item, index) => `<li id="${id}-${index + 1}">${render(item)}</li>`).join("")}</ol>` : `<p>${empty}</p>`;

const figure = (id: string, diagram: Diagram, reason = "") => {
  const { svg, key, description } = draw(diagram, `${id}-text`);
  const items = description.map((line) => `<li>${escapeHtml(line)}</li>`).join("");
  return `<figure><div class="scroll" tabindex="0" role="group" aria-label="Diagram, scrolls sideways on small screens">${svg}</div><figcaption><b>${escapeHtml(endSentence(diagram.claim))}</b> ${key}${reason}</figcaption></figure><details><summary>Read the diagram as text</summary><ul id="${id}-text">${items}</ul></details>`;
};

export const drawFigure = (id: string, diagram: Diagram, reason: string) =>
  `<style>#${id}-figure{${diagramStyles}}</style><div id="${id}-figure">${definitions([diagram])}${figure(id, diagram, escapeHtml(reason))}</div>`.replace(
    /(id="|url\(#|href="#)(arrow|hatch|dots|icon-)/g,
    `$1${id}-$2`,
  );

export const afterText = (after: number[]) => (after.length ? after.map((number) => `Step ${number}`).join(", ") : "Nothing, it can start right away");

export const decisionText = ({ question, choices }: { question: string; choices: string[] }) => `${question} ${choices.join(" or ")}`;

export const layoutReason = ({ plan_type, diagram, layout_reason }: PlanSpec) =>
  layout_reason
    ? ` Layout: ${layoutNames[diagram.layout]}; the usual one for this plan type is ${layoutNames[layoutByPlanType[plan_type]]}. Reason: ${endSentence(layout_reason)}`
    : "";

export const renderPlan = (spec: PlanSpec) => {
  const { identity } = spec;
  const body = [
    `<header id="identity"><h1>${escapeHtml(spec.title)}</h1><dl>`,
    fact("Thread", `<code>${identity.thread_id}</code>`),
    fact("Plan version", `${identity.plan_version}`),
    identity.base_commit ? fact("Base commit", `<code>${identity.base_commit}</code>`) : "",
    fact("Plan type", spec.plan_type.replace("-", " ")),
    "</dl></header>",
    section(
      "goal",
      "Goal",
      `<p>${escapeHtml(endSentence(spec.goal.summary))}</p><p><b>Out of scope:</b> ${escapeHtml(endSentence(spec.goal.out_of_scope))}</p>`,
    ),
    section("diagram", layoutQuestions[spec.diagram.layout], figure("diagram", spec.diagram, escapeHtml(layoutReason(spec)))),
    spec.second_diagram ? section("diagram-2", layoutQuestions[spec.second_diagram.layout], figure("diagram-2", spec.second_diagram)) : "",
    spec.details?.length
      ? section("details", "Details", spec.details.map(({ title, text }, index) => `<div id="details-${index + 1}"><h3>${escapeHtml(title)}</h3><pre>${escapeHtml(text)}</pre></div>`).join(""))
      : "",
    section(
      "steps",
      "Steps",
      list("step", spec.steps, "", (step) =>
        `<h3>${escapeHtml(step.title)}</h3><dl>${fact("Changes", step.changes === null ? "Nothing" : escapeHtml(step.changes))}${fact("How it is checked", escapeHtml(step.check))}${step.after ? fact("Starts after", escapeHtml(afterText(step.after))) : ""}${step.simple ? fact("Size", "Small, for a smaller model") : ""}${step.owner_decides ? fact("The owner decides first", escapeHtml(decisionText(step.owner_decides))) : ""}</dl>`,
      ),
    ),
    section(
      "risks",
      "Risks",
      list("risk", spec.risks, "The plan names no risks.", (item) =>
        `<h3>${escapeHtml(item.risk)}</h3><dl>${fact("Way back", item.way_back === null ? "<b>There is no way back.</b>" : escapeHtml(item.way_back))}</dl>`,
      ),
    ),
    section(
      "questions",
      "Questions",
      list("question", spec.questions, "The plan has no open questions.", (item) =>
        `<h3>${escapeHtml(item.question)}</h3><dl>${fact("Recommendation", escapeHtml(item.recommendation))}</dl>`,
      ),
    ),
  ];
  const diagrams = spec.second_diagram ? [spec.diagram, spec.second_diagram] : [spec.diagram];
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(spec.title)}</title><style>${styles}</style></head><body>${definitions(diagrams)}<main>${body.join("")}</main></body></html>\n`;
};
