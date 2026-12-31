# packages/ui

Every component that the screens of anvil use: shadcn/ui on the BiXKU tokens. It only draws. Loading data belongs to the apps, which import one file at a time, such as `@anvil/ui/button`.

Read first, in this order:
1. `packages/ui/brand/README.md`: where the tokens come from, and the rules for screens. Never edit the tokens here.
2. `packages/ui/src/styles.css`: the colors, shadows and sizes made from the tokens, and the variants `phone:`, `desk:` and `touch:`.
3. `packages/ui/src/button.tsx`: the pattern of a component, with its variants and `cn`.
4. `packages/ui/src/app-shell.tsx`: the frame around the pages of the app, with the sidebar and the menu of a phone.
