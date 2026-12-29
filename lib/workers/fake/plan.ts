import type { PlanComment, PlanDraft } from "@/lib/contracts/pr4";

const ENTITIES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

const escape = (text: string) => text.replace(/[&<>"']/g, (character) => ENTITIES[character]);

export function fakePlan(title: string, comments: PlanComment[]): PlanDraft {
  const changes = comments
    .map(({ sectionId, text }) => `<li>${escape(sectionId)}: ${escape(text)}</li>`)
    .join("");

  return {
    summary: `Scripted proposal for "${title}", with ${comments.length} requested changes applied.`,
    html: [
      '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Scripted proposal</title></head><body>',
      `<section id="goal"><h1>Goal</h1><p>${escape(title)}</p></section>`,
      '<section id="steps"><h2>Steps</h2><ol><li>Finish with a scripted response.</li></ol></section>',
      '<section id="risks"><h2>Risks</h2><p>None. Nothing outside this process changes.</p></section>',
      changes && `<section id="changes"><h2>Requested changes</h2><ul>${changes}</ul></section>`,
      "</body></html>",
    ].join(""),
  };
}
