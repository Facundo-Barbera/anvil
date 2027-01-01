// What somebody with a session gets, as the e2e user. See .github/workflows/vercel-cpu.yml, with which it goes away.
import { e2eToken, expect, ORIGIN, signInAs } from "./production.mjs";

const cookie = (await signInAs(1, e2eToken())).join("; ");
const ask = (path, init = {}) => fetch(`${ORIGIN}${path}`, { redirect: "manual", ...init, headers: { cookie, ...init.headers } });
for (const [path, status, has] of [["/", 307], ["/threads", 200, "New thread"], ["/flows", 200], ["/settings", 200], ["/passkey", 200, "Your passkeys"], ["/api/session", 200, '"ok":true'], ["/sign-in", 200, "Sign in with passkey"]]) {
  const response = await ask(path);
  const text = await response.text();
  console.log(path, response.status, response.headers.get("location") ?? "", response.headers.get("x-vercel-cache"), has ? `has "${has}": ${text.includes(has)}` : "", `theme script: ${text.includes("dataset.theme")}`);
  expect(response.status === status || (status === 307 && response.status < 400), `${path} answered ${response.status}`);
  expect(!has || text.includes(has), `${path} lacks ${has}`);
}
const out = await ask("/api/session", { method: "DELETE", headers: { origin: ORIGIN } });
console.log("signed out", out.status);
