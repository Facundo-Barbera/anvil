import tokens from "@anvil/ui/brand/tokens.json";

const { color: { light, dark }, font, radius } = tokens;
const colors = (of: typeof light | typeof dark) => `--page:${of.page.value};--text:${of.text.value};--muted:${of.muted.value}`;

// For the pages that stand in when nothing of the app can be drawn, so they carry their own look.
export const BARE_STYLE = `
:root{color-scheme:light dark;${colors(light)}}
@media (prefers-color-scheme:dark){:root{${colors(dark)}}}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--page);color:var(--text);font:${font.size.md}px/1.5 ${font.family}}
main{max-width:26rem;padding:1.5rem;text-align:center}
h1{margin:0 0 .5rem;font-size:1rem;font-weight:${font.weight.medium}}
p{margin:0 0 1.5rem;color:var(--muted)}
a{display:inline-block;padding:.625rem 1.25rem;border-radius:${radius.control}px;background:var(--text);color:var(--page);text-decoration:none}
`;
