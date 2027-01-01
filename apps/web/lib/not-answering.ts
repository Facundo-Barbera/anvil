import { NextResponse } from "next/server";
import tokens from "@anvil/ui/brand/tokens.json";

// A whole minute would be long for a person, and a few seconds would ask a slow database for the same again and again.
const AGAIN_S = 20;

const { light, dark } = tokens.color;
const colors = (of: typeof light | typeof dark) =>
  `--page:${of.page.value};--text:${of.text.value};--muted:${of.muted.value};--border:${of.border.value}`;

// Nothing of the app can be shown without knowing who asks, so this page needs nothing else. It opens the same address again by
// itself, and its link does it at once.
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta http-equiv="refresh" content="${AGAIN_S}">
<title>anvil</title>
<style>
:root{${colors(light)}}
@media (prefers-color-scheme:dark){:root{${colors(dark)}}}
body{margin:0;min-height:100dvh;display:grid;place-items:center;background:var(--page);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:26rem;padding:1.5rem;text-align:center}
h1{margin:0 0 .5rem;font-size:1.25rem}
p{margin:0 0 1.5rem;color:var(--muted)}
a{display:inline-block;padding:.625rem 1.25rem;border:1px solid var(--border);border-radius:.5rem;color:inherit;text-decoration:none}
</style>
</head>
<body>
<main role="alert">
<h1>anvil is not answering right now</h1>
<p>Nothing is lost, and your threads keep running. This page tries again by itself in ${AGAIN_S} seconds.</p>
<a href="">Try again</a>
</main>
</body>
</html>
`;

export const notAnswering = () =>
  new NextResponse(PAGE, {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "private, no-store", "Retry-After": String(AGAIN_S) },
  });
