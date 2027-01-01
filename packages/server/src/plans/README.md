# Plan library

`buildPlan(spec)` checks a JSON spec and returns `{ ok: true, spec, html, sha256, summary, sections }`, or `{ ok: false, errors }` where each error has a `path` and a `message`. The same spec always gives the same HTML file. The file has no scripts and loads nothing.

`details` holds sections in Markdown, for a proposal that needs headings, tables, code or more diagrams. The file has them as they were written. The review screens show them with `Markdown` of `packages/ui`, which draws ```` ```mermaid ```` blocks in the browser (`diagram.tsx`) and leaves out pictures, because they could change after the approval.

The layouts drawn so far are `dependency-graph`, `timeline` and `architecture`. Plan types whose usual layout is not drawn yet must use one of these and give a `layout_reason`.

Each block has an HTML `id` that serves as its `section_id` for comments: `identity`, `goal`, `diagram`, `diagram-2`, `details-1`, `steps`, `risks`, `questions`, and items such as `step-1`, `risk-1` and `question-1`.

`store.ts` saves and reads versions. `submitPlan(thread, content, submitter)` fills in the identity, builds the plan, stores it as the next version and leaves the thread waiting for approval, in one transaction. The thread itself uses it at a step declared as `approval`, and so do the owner and their bots, for any plan and in any state of its thread: work that runs stops, and a thread that is over opens again. Only a thread that ended inside an open run refuses it. Any earlier approval is cleared, and each version keeps who wrote it. Stored versions never change. `readPlan` and `listPlanVersions` take a Supabase client: the owner's session, which row level security limits, or the admin client after the caller has checked that the bot reaches the project.

`createPlan` makes a plan that no thread wrote. Everything about a plan belongs to a thread, so it gets one that waits from its first moment: no machine starts, and `only_plan` keeps it in Plans and out of the list of threads until it works. If a flow does the work, it stays a plan. `drawn.ts` draws the dependency graph of a plan that has no diagram of its own, and draws it again when the steps change. `edit.ts` is what the editor uses: `previewPlan` gives the sections as the page of a plan shows them, and `savePlan` writes the next version, unless there is a newer one than the one the owner began with. Bots use `create_plan` and `update_plan` over MCP (`lib/mcp/plans.ts`).

`turns.ts` is what a worker uses. `check` finds errors in a draft without storing it. `submit` stores the proposal of the turn that is still running, and does nothing if that turn is over.

`streams.ts` says what each step waits for: its `after`, or else the arrows of the diagrams, or else the earlier steps that its words name and those that change a file it works with. A step with none of these starts right away, next to the others. `flow.ts` writes the plan as a recipe, and `run.ts` stores and starts it. See [docs/recipes.md](../../../../docs/recipes.md#flows-of-plans).

`compare.ts` lists the parts of a plan for the review screens and marks each one as same, changed, new or removed against an older version. A step also has its stream, what it waits for and whether it is small, from `streams.ts`. The screens draw every version from its stored JSON, so older plans look like new ones. Diagrams are drawn there with the same code as in the file, and their parts are listed only when they changed. Steps, risks and questions are matched by their text first and by their number after that. `threads.ts` reads the threads that have a plan and the comments that sent a version back.

`review.ts` turns a review into a decision. There is one for the whole plan: comments with a `section_id`, and the answers that differ from the recommended ones. With a request for changes they are its comments, as `request_changes` has them over MCP. With an approval they go into its note, and the answers are stored next to it too.

`list.ts` is the list of Plans: `planView` reads what the address asks for, and `listPlans` gets one page of it. The database function `private.plans_of` says where each plan stands (`draft`, `waiting`, `approved`, `running` or `finished`), how it ended and which run does it. A finished plan can be archived, which deletes nothing. Whatever happens to its thread or its flow after that brings it back.
