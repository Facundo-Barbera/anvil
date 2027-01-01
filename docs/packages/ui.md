# packages/ui

Every component that the screens of anvil use: shadcn/ui on BiXKU tokens. It loads no data. Apps import one file at a time, such as `@anvil/ui/button`; there is no index.

Read first:
1. `packages/ui/brand/README.md`: where the tokens come from, and the rules for screens. Never edit the tokens here.
2. `packages/ui/src/styles.css`: the steps anvil adds to the tokens, and the variants `phone:`, `desk:` and `touch:`.
3. `packages/ui/src/button.tsx`: a small component that shows the pattern, with variants and `cn`.
4. `packages/ui/src/app-shell.tsx`: the frame around the pages, with the sidebar and the menu of a phone.
