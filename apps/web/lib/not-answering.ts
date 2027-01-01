import { NextResponse } from "next/server";
import { BARE_STYLE } from "./bare-page";

// A whole minute would be long for a person, and a few seconds would ask a slow database for the same again and again.
const AGAIN_S = 20;

// Nothing of the app can be shown without knowing who asks, so this page needs nothing else. It opens the same address again by
// itself, and its link does it at once.
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta http-equiv="refresh" content="${AGAIN_S}">
<title>anvil</title>
<style>${BARE_STYLE}</style>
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
