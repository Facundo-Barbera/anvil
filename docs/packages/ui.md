# packages/ui

Every component that the screens of anvil use: shadcn/ui on BiXKU tokens. It loads no data and never imports an app. Apps import one file at a time, such as `@anvil/ui/button`.

Read first:

1. `packages/ui/brand/README.md`: the rules for screens, and where the tokens come from. Never edit the tokens here.
2. `packages/ui/src/styles.css`: the variables, text sizes and the variants `phone:`, `desk:` and `touch:`.
3. `packages/ui/src/button.tsx`: the usual shape of a component, with its variants and `cn`.
4. `packages/ui/src/app-shell.tsx`: the frame around the pages, with the sidebar and the menu of a phone.
