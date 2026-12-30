# packages/ui

Every component anvil's screens use: shadcn/ui on BiXKU tokens. It loads no data.
Screens import from `@anvil/ui/*`; web keeps no Radix, shadcn or copies of its own.

Read first, under `packages/ui/`:
1. `brand/README.md`: rules for screens. The brand files are copies: never edit them here.
2. `src/styles.css`: the steps added between tokens, and what `phone`, `desk` and `touch` mean.
3. `src/app-shell.tsx`: the frame of a page, with its sidebar.
4. `src/button.tsx`: the most imported component.
