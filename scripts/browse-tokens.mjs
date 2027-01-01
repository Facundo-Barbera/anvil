// A token that one bot issues for another over MCP, from its first use to its end, with a look at it in Settings.
// Nothing here prints a token.
import { call, E2E, newToken, query, REPOSITORY } from "./production.mjs";

const ADMIN = "token-check";
const BOT = "token-check-issued";
// How Settings shows that handle.
const LABEL = "Token check issued";
const NAME = "browser check";
// A project of the e2e user without a repository, which its pages do not show. ADMIN never administers it.
const OTHER = "token-check";

const ask = (text, variables) => query(text, { e2e: E2E, admin: ADMIN, bot: BOT, repository: REPOSITORY, other: OTHER, ...variables });

// The e2e user has no way to make the first token or its write access, so neither of them outlives the check.
const end = () =>
  ask(
    `update public.client_tokens set revoked_at = clock_timestamp()
     where revoked_at is null and client_id in (
       select c.id from public.clients c join public.people u on u.user_id = c.owner_id where u.email = :'e2e' and c.name in (:'admin', :'bot'));
     update public.repository_write_grants set revoked_at = clock_timestamp(), revoked_by = :'admin'
     where revoked_at is null and client_id in (
       select c.id from public.clients c join public.people u on u.user_id = c.owner_id where u.email = :'e2e' and c.name in (:'admin', :'bot'));`,
  );

async function begin() {
  const { token, hash, hint } = newToken();
  await end();
  await ask(
    `insert into public.clients (owner_id, name, is_test) select user_id, :'admin', true from public.people where email = :'e2e'
     on conflict (owner_id, name) do nothing;
     insert into public.projects (owner_id, name, repository)
     select u.user_id, 'anvil', :'repository' from public.people u
     where u.email = :'e2e' and not exists (select 1 from public.projects where owner_id = u.user_id and repository = :'repository');
     insert into public.projects (owner_id, name) select user_id, :'other' from public.people where email = :'e2e'
     on conflict (owner_id, name) do nothing;
     insert into public.client_tokens (client_id, owner_id, token_hash, hint, expires_at)
     select c.id, c.owner_id, :'hash', :'hint', now() + interval '1 hour'
     from public.clients c join public.people u on u.user_id = c.owner_id where u.email = :'e2e' and c.name = :'admin';`,
    { hash, hint },
  );
  return token;
}

const allowWrites = (client, project) =>
  ask(
    `insert into public.repository_write_grants (owner_id, project_id, client_id, granted_by, expires_at)
     select c.owner_id, p.id, c.id, :'admin', now() + interval '1 hour'
     from public.clients c join public.people u on u.user_id = c.owner_id
     join public.projects p on p.owner_id = c.owner_id and :'project' in (p.name, p.repository)
     where u.email = :'e2e' and c.name = :'client';`,
    { client, project },
  );

const refusal = (work) => work.then(() => "nothing refused", ({ code, status, message }) => code ?? (status ? `HTTP ${status}` : message));

export async function useTokens({ open, check, shoot, wide }) {
  const admin = await begin();
  try {
    const wanted = { bot: BOT, token_name: NAME, projects: [REPOSITORY] };
    const refused = await Promise.all([
      refusal(call("issue_bot_token", wanted, admin)),
      refusal(call("list_bot_tokens", {}, admin)),
      refusal(call("revoke_bot_token", { bot: BOT, token_name: NAME }, admin)),
    ]);
    check("A bot that administers no project cannot issue, list or revoke tokens", refused.every((code) => code === "not_project_admin"), refused.join(", "));

    await allowWrites(ADMIN, REPOSITORY);
    const { token, ...issued } = await call("issue_bot_token", wanted, admin);
    check("A bot issues a token for a project it administers", issued.projects.length === 1 && !issued.projects[0].write_access, JSON.stringify(issued));

    const { projects } = await call("list_projects", {}, token);
    check("The issued token works, and sees its project", projects.length === 1 && projects[0].repository === REPOSITORY, projects.map(({ project }) => project).join(", "));
    const outside = await Promise.all([
      refusal(call("register_project", { repository: REPOSITORY }, token)),
      refusal(call("create_thread", { prompt: "Nothing" }, token)),
      refusal(call("issue_bot_token", wanted, token)),
    ]);
    check("It cannot act outside its project or issue tokens", outside.join() === "out_of_scope,out_of_scope,not_project_admin", outside.join(", "));

    const listed = await call("list_bot_tokens", {}, admin);
    const mine = listed.tokens.find(({ bot, token_name }) => bot === BOT && token_name === NAME);
    check("The list has it with its last use and without the token", mine?.state === "active" && mine.last_used_at !== null && !JSON.stringify(listed).includes(token));

    const elsewhere = { bot: BOT, token_name: "through anvil", projects: [OTHER] };
    const without = await Promise.all([
      refusal(call("issue_bot_token", elsewhere, admin)),
      refusal(call("issue_bot_token", { ...elsewhere, write_access: true }, admin)),
    ]);
    check("Who administers anvil cannot give a bot access it does not have", without.every((code) => code === "not_project_admin"), without.join(", "));

    await allowWrites(BOT, OTHER);
    const through = await call("issue_bot_token", { ...elsewhere, write_access: true }, admin);
    const reached = (await call("list_projects", {}, through.token)).projects.map(({ project, write_access }) => ({ project, write_access }));
    const theirs = (await call("list_bot_tokens", {}, admin)).tokens.find(({ token_name }) => token_name === elsewhere.token_name);
    const gone = await call("revoke_bot_token", { bot: BOT, token_name: elsewhere.token_name }, admin);
    check(
      "Who administers anvil issues, lists and revokes a token where the bot already has write access",
      reached.length === 1 && reached[0].project === OTHER && reached[0].write_access && theirs?.issued_by === ADMIN && gone.revoked,
      JSON.stringify({ reached, theirs }),
    );

    const page = await open(wide, "/settings/tokens");
    const row = page.getByRole("table", { name: "Tokens issued by bots" }).getByRole("row").filter({ hasText: NAME }).filter({ hasText: BOT });
    await row.waitFor();
    const text = (await row.innerText()).replace(/\s+/g, " ");
    const revoke = row.getByRole("button", { name: `Revoke: ${NAME} of ${LABEL}` });
    const shows = text.includes("Active") && !text.includes("Never") && (await revoke.isVisible()) && !(await page.content()).includes(token);
    check("Settings shows it with its bot, projects and last use", shows, text);
    await shoot(page, "11-tokens");

    const { revoked } = await call("revoke_bot_token", { bot: BOT, token_name: NAME }, admin);
    const after = await refusal(call("list_projects", {}, token));
    check("It stops working once it is revoked over MCP", revoked && after === "HTTP 401", after);

    const again = await call("issue_bot_token", { ...wanted, write_access: true }, admin);
    await page.setViewportSize(wide);
    await page.reload();
    await revoke.click();
    await page.getByRole("dialog").getByRole("button", { name: "Revoke", exact: true }).click();
    await row.getByText("Revoked").waitFor();
    const ended = await refusal(call("list_projects", {}, again.token));
    check("One with write access stops working once it is revoked in Settings", again.projects[0].write_access && ended === "HTTP 401", ended);
    await page.context().close();
  } finally {
    await end();
  }
}
