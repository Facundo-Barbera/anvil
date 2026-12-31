# packages/ui

Every component that the screens of anvil use: shadcn/ui on BiXKU tokens. It loads no data. `apps/web` imports each file by its name, such as `@anvil/ui/button`.

Read first:
- `packages/ui/brand/README.md`: where the tokens come from, never edited here, and the rules for screens
- `packages/ui/src/styles.css`: the theme, and what `phone:`, `desk:` and `touch:` mean
- `packages/ui/src/button.tsx`: the pattern of a small component, with its variants
- `packages/ui/src/app-shell.tsx`: the frame around every page, with the sidebar and the menu of a phone
