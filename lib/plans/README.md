# Plan library

`buildPlan(spec)` checks a JSON spec and returns `{ ok: true, html, sha256 }`, or `{ ok: false, errors }` where each error has a `path` and a `message`. The same spec always gives the same HTML file. The file has no scripts and loads nothing.

- `npm run plan -- <spec.json> <plan.html>` draws a plan and prints its hash.
- `npm run plan -- --schema` prints the JSON Schema of the spec.
- `npm run e2e:plan` draws the examples in `e2e/specs`.

The layouts drawn so far are `dependency-graph`, `timeline` and `architecture`. Plan types whose usual layout is not drawn yet must use one of these and give a `layout_reason`.

Each block has an HTML `id` that serves as its `section_id` for comments: `identity`, `goal`, `diagram`, `diagram-2`, `steps`, `risks`, `questions`, and items such as `step-1`, `risk-1` and `question-1`.
