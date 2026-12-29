# BiXKU brand files

Copies of `brand/` in `Facundo-Barbera/bixku`. They are the only source of color, type, spacing, radius and border in anvil. Do not edit them here.

Source commit: `499396c9bad60cdce75c834e4d7ab05d93cb3cbb`

| Here | In bixku |
| --- | --- |
| `packages/ui/brand/tokens.css` | `packages/ui/brand/tokens/tokens.css` |
| `packages/ui/brand/tokens.json` | `packages/ui/brand/tokens/tokens.json` |
| `packages/ui/brand/bixku-logo-oscuro.svg`, `packages/ui/brand/bixku-logo-claro.svg` | `packages/ui/brand/svg/` |
| `apps/web/app/icon.svg` | `packages/ui/brand/favicon/favicon.svg` |
| `apps/web/app/favicon.ico` | `packages/ui/brand/favicon/favicon.ico` |
| `apps/web/app/apple-icon.png` | `packages/ui/brand/favicon/favicon-180.png` |

`src/styles.css` reads `tokens.css`. Plan files (`apps/web/lib/plans`) and the browser theme color read `tokens.json`, because a plan must carry its own styles. JetBrains Mono comes from `@fontsource/jetbrains-mono`, whose family name matches `--font-mono`.

To update, copy the files again from one bixku commit, change the commit above, and run `npm run check`. `supabase/templates/code.html` repeats a few values by hand, because email cannot load variables.

## Rules for anvil screens

- Use only the token variables. Layout widths are multiples of `--space-8`.
- Controls take a `--color-muted` border, so they reach 3:1. Panels and dividers take `--color-border`.
- Every state has words and an icon, never color alone.
- Icons come from `apps/web/app/icons.tsx`. No emojis.
