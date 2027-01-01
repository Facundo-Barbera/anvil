# BiXKU brand files

Copies of `brand/` in `Facundo-Barbera/bixku`. They are the only source of color, spacing, radius and font in anvil. Do not edit them here. The steps that anvil adds between them, such as tints, hairlines, shadows and two text sizes, are in `src/styles.css` and come from the same variables.

Source commit: `499396c9bad60cdce75c834e4d7ab05d93cb3cbb`

| Here | In bixku |
| --- | --- |
| `packages/ui/brand/tokens.css` | `packages/ui/brand/tokens/tokens.css` |
| `packages/ui/brand/tokens.json` | `packages/ui/brand/tokens/tokens.json` |
| `packages/ui/brand/bixku-logo-oscuro.svg`, `packages/ui/brand/bixku-logo-claro.svg` | `packages/ui/brand/svg/` |
| `apps/web/app/icon.svg` | `packages/ui/brand/favicon/favicon.svg` |
| `apps/web/app/favicon.ico` | `packages/ui/brand/favicon/favicon.ico` |
| `apps/web/app/apple-icon.png` | `packages/ui/brand/favicon/favicon-180.png` |

`apps/web/public/icon-*.png`, for the home screen of a phone, are `apps/web/app/icon.svg` drawn at 192 and 512 pixels. The maskable one has the same drawing with room around it.

`src/styles.css` reads `tokens.css`. Plan files (`packages/server/src/plans`) and the browser theme color read `tokens.json`, because a plan must carry its own styles. JetBrains Mono comes from `@fontsource/jetbrains-mono`, whose family name matches `--font-mono`.

To update, copy the files again from one bixku commit, change the commit above, and run `npm run check`. `supabase/templates/code.html` repeats a few values by hand, because email cannot load variables.

## Rules for anvil screens

- Use only the token variables. Layout widths are multiples of `--space-8`.
- Controls have no border at rest: a tint, or only their words and icon. Raised things, such as the composer, menus and cards, take a hairline and a soft shadow. No dashed lines. Focus always shows the accent outline.
- Order comes from size, weight and space: page title, `text-title`, `text-heading`, `text-prose`, `text-sm`, `text-xs`.
- `phone:`, `desk:` and `touch:` in `src/styles.css` say what a phone is. On touch, controls are 44 px high and fields have 16 px text.
- What is wider than its place scrolls inside `side-scroll.tsx`, which says so in words.
- What is chosen has a mark besides its color: a bar, a check or heavier text.
- Every state has words and an icon, never color alone.
- Icons come from Lucide. No emojis.
