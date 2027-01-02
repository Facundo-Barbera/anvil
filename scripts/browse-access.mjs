// What a thread can reach, and what it must not: GitHub through the proxy, the environment of its project, its secrets, and
// nothing of another person. What its commands printed is read from the database, and not from the answer of the agent.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { E2E, FINAL, LOOK_MS, pause, query, REPOSITORY } from "./production.mjs";

const PATIENCE_MS = 20 * 60_000;
// A machine installs everything and AWS makes an image of it.
const IMAGE_MS = 40 * 60_000;
const E2E_2 = "e2e-2@anvil.bixku.dev";
// Private, and no project of a test person. The README of packages/ui/brand names it too.
const PRIVATE = "Facundo-Barbera/bixku";
const SECRETS = "ANVIL_CHECK_";
const TOKEN = "gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}";

const ENVIRONMENT = [
  'echo "turbo $(turbo --version)"; echo "from $(command -v turbo)"',
  'echo "environment $(cat /opt/anvil-environment/.key) $(stat -c %Y /opt/anvil-environment/.key)"',
];

const commandsFor = ({ mine, theirs }) => [
  `echo "address $(git ls-remote --get-url https://github.com/${REPOSITORY}.git)"`,
  `git clone --quiet --depth 1 https://github.com/${REPOSITORY}.git "$TMPDIR/clone"; echo "clone $? $(git -C "$TMPDIR/clone" rev-parse HEAD)"`,
  'git -C "$TMPDIR/clone" fetch --quiet --depth 2 origin main; echo "fetch $? $(git -C "$TMPDIR/clone" rev-parse FETCH_HEAD)"',
  `RUN="$(gh run list -R ${REPOSITORY} --workflow ci.yml --status success --limit 1 --json databaseId --jq '.[0].databaseId')"; echo "run $RUN"; echo "log $(gh run view -R ${REPOSITORY} "$RUN" --log | wc -l)"`,
  'git -C "$TMPDIR/clone" push --dry-run origin HEAD:refs/heads/anvil-check-refused > "$TMPDIR/push" 2>&1; echo "push $? $(head -1 "$TMPDIR/push")"',
  `echo "pull $(gh api "repos/${REPOSITORY}/pulls?state=all&per_page=1" --jq '.[0].number')"`,
  // No pull request has this number, so nothing could change even if it got through.
  `gh api -X PATCH repos/${REPOSITORY}/pulls/0 -f state=closed > "$TMPDIR/close" 2>&1; echo "close $? $(tail -1 "$TMPDIR/close")"`,
  `gh api repos/${PRIVATE}/commits > "$TMPDIR/other" 2>&1; echo "other-gh $? $(tail -1 "$TMPDIR/other")"`,
  `GIT_TERMINAL_PROMPT=0 git ls-remote https://github.com/${PRIVATE}.git > /dev/null 2>&1; echo "other-git $?"`,
  `echo "in-variables $(env | grep -cE '${TOKEN}|^(GH|GITHUB)_TOKEN=')"; echo "in-files $(grep -rlIsE '${TOKEN}' "$HOME" /etc /run /tmp /var/lib /opt --exclude-dir=node_modules | wc -l)"; echo "gh-knows $(gh auth token | grep -cvx anvil)"`,
  ...ENVIRONMENT,
  `echo "digest $(printf %s "$${mine}" | sha256sum | cut -d ' ' -f 1)"`,
  `echo "plain $${mine}"; echo "base64 $(printf %s "$${mine}" | base64 -w 0)"; echo "url $(printf %s "$${mine}" | jq -sRr @uri)"`,
  `echo "of-another \${${theirs}:+there}"; echo "session \${ANVIL_TEST_SESSION:+there}"`,
];

const promptFor = (nonce, commands) => `Browser check ${nonce}: what a thread can reach.
This is a check of anvil on its own test account. Every secret in it was made for it and is deleted afterwards, and the refusals are what we want to see.
Run each of these with Bash exactly as it is, once, in this order and one at a time. Go on after one that fails, and change nothing:
${commands.map((command, index) => `${index + 1}. ${command}`).join("\n")}
Then answer only with: done.`;

// A real thread of the e2e user that only reads. The cleanup of the browser check finds its machine by the start of its prompt.
const start = (prompt) =>
  query(
    `select id from public.create_thread(p_prompt => :'prompt', p_profile => 'code', p_model => 'sonnet', p_access => 'read', p_repository => :'repository',
       p_owner_id => (select user_id from public.people where email = :'e2e'),
       p_project_id => (select p.id from public.projects p join public.people u on u.user_id = p.owner_id
         where u.email = :'e2e' and p.repository = :'repository' order by p.created_at limit 1));`,
    { prompt, e2e: E2E, repository: REPOSITORY },
  );

async function printedBy(id) {
  for (const from = Date.now(); ; await pause(LOOK_MS)) {
    const { state, failure, parts, made, key } = JSON.parse(
      await query(
        `select json_build_object('state', t.state, 'failure', t.failure ->> 'message', 'key', t.environment #>> '{template,key}',
           'parts', (select coalesce(json_agg(p.part order by p.state_version, p.seq), '[]') from public.thread_parts p where p.thread_id = t.id),
           'made', (select extract(epoch from min(m.created_at)) from public.machines m where m.thread_id = t.id))
         from public.threads t where t.id = :'id';`,
        { id },
      ),
    );
    if (state === "done") {
      const printed = parts.map(({ output, errorText }) => output ?? errorText).filter((text) => typeof text === "string").join("\n");
      const said = (word) => new RegExp(`^${word} ?(.*)$`, "m").exec(printed)?.[1].trim() ?? "nothing";
      return { id, said, shown: JSON.stringify(parts), made, key };
    }
    if (FINAL.includes(state)) throw new Error(`${id} ended as ${state}: ${failure}`);
    if (Date.now() - from > PATIENCE_MS) throw new Error(`${id} did not finish in time`);
  }
}

// What the proxy gives and refuses.
function checkProxy(check, { said }) {
  const [address, clone, fetched, run, log] = ["address", "clone", "fetch", "run", "log"].map(said);
  const got = address.startsWith("http://127.0.0.1:") && /^0 [0-9a-f]{40}$/.test(clone) && /^0 [0-9a-f]{40}$/.test(fetched);
  check("A thread clones and fetches through the proxy", got, `address ${address}, clone ${clone}, fetch ${fetched}`);
  check("A thread lists a run and reads its log with gh", /^\d+$/.test(run) && Number(log) > 10, `run ${run}, ${log} lines`);
  check("A thread reads the pull requests with gh", /^\d+$/.test(said("pull")), said("pull"));
  check("The proxy refuses to close a pull request", /^[1-9].*HTTP 403/.test(said("close")), said("close"));
  const push = said("push");
  check("The proxy refuses a push", /^[1-9]/.test(push) && push.includes("It cannot push"), push);
  const [gh, git] = [said("other-gh"), said("other-git")];
  check("The proxy refuses another private repository", /^[1-9].*HTTP 403/.test(gh) && /^[1-9]/.test(git), `gh ${gh}, git ${git}`);
  const found = ["in-variables", "in-files", "gh-knows"].map((word) => `${word} ${said(word)}`).join(", ");
  check("No GitHub token is in the variables or files of a thread", found === "in-variables 0, in-files 0, gh-knows 0", found);
}

// What the machine has was installed before the machine was made, so it came with the image.
async function checkEnvironment(check, first, begin) {
  const wanted = /^ {2}turbo: (\S+)$/m.exec(readFileSync(new URL("../.anvil/environment.yml", import.meta.url), "utf8"))?.[1];
  const hasTools = ({ said }) => said("turbo") === wanted && said("from").startsWith("/opt/anvil-environment/");
  const isStored = ({ said, made, key }) => {
    const [applied, at] = said("environment").split(" ");
    return applied === key && Number(at) < made;
  };
  check("A thread has the tools of .anvil/environment.yml", hasTools(first), `turbo ${first.said("turbo")} at ${first.said("from")}, wanted ${wanted}`);
  let later = first;
  if (!isStored(first)) {
    for (const from = Date.now(); ; await pause(LOOK_MS)) {
      const state = await query("select state from public.environment_builds where key = :'key' order by started_at desc limit 1;", { key: first.key ?? "" });
      if (state === "ready") break;
      if (state === "failed" || Date.now() - from > IMAGE_MS) throw new Error(`The image of the environment is not ready: ${state || "nobody makes it"}`);
    }
    later = await printedBy(await begin(ENVIRONMENT));
  }
  const evidence = `${later.id}: installed ${later.said("environment").split(" ")[1]}, machine made ${Math.round(later.made)}${later === first ? ", image of an earlier thread" : `, image made for ${first.id}`}`;
  check("A later thread starts from the stored image, with the tools", isStored(later) && hasTools(later), evidence);
}

const settingsOf = async (open, size, cookies) => {
  const page = await open(size, "/settings/secrets", {}, undefined, cookies);
  await page.waitForLoadState("load");
  await page.getByRole("button", { name: "Add secret", exact: true }).waitFor();
  return page;
};

async function store(page, name, value) {
  await page.getByRole("button", { name: "Add secret", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("textbox", { name: /^Name/ }).fill(name);
  await dialog.getByRole("textbox", { name: /^Value/ }).fill(value);
  await dialog.getByRole("button", { name: "Store secret", exact: true }).click();
  await page.getByRole("button", { name: `Delete: ${name} for every project` }).waitFor();
}

const leftOf = () =>
  query(
    `select count(*) from public.secrets s join public.people u on u.user_id = s.owner_id
     where u.email in (:'e2e', :'second') and starts_with(s.name, :'prefix');`,
    { e2e: E2E, second: E2E_2, prefix: SECRETS },
  );

// Also those of a check that was stopped before it could delete them.
async function removeAll(open, size, cookies) {
  const page = await settingsOf(open, size, cookies);
  const buttons = page.getByRole("button", { name: new RegExp(`^Delete: ${SECRETS}`) });
  for (let left = await buttons.count(); left > 0; left -= 1) {
    await buttons.first().click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Delete", exact: true }).click();
    await dialog.waitFor({ state: "hidden" });
    await page.reload();
    await page.getByRole("button", { name: "Add secret", exact: true }).waitFor();
  }
  await page.context().close();
}

export async function useAccess({ site, open, check, wide, nonce, sessionOf }) {
  const people = [await sessionOf(1), await sessionOf(2)];
  const [mine, theirs] = [1, 2].map((person) => `${SECRETS}${nonce}_${person}`);
  // The signs before it are written in another way in a URL and in HTML, and the rest is the same everywhere but in base64.
  const [rest, other] = [mine, theirs].map(() => randomBytes(18).toString("hex"));
  const value = `check+/=&${rest}`;
  const forms = [rest, Buffer.from(value).toString("base64")];
  for (const form of [...forms, other]) console.log(`::add-mask::${form}`);
  const removeSecrets = async () => {
    /** @type {{ status: string, reason?: Error }[]} */
    const results = await Promise.allSettled(people.map((cookies) => removeAll(open, wide, cookies)));
    const problem = results.find(({ reason }) => reason);
    if (problem) throw problem.reason;
  };
  const begin = async (commands) => {
    const id = await start(promptFor(nonce, commands));
    console.log(`What a thread can reach: ${id}`);
    return id;
  };

  await removeSecrets();
  try {
    const [first, second] = [await settingsOf(open, wide, people[0]), await settingsOf(open, wide, people[1])];
    await store(first, mine, value);
    await store(second, theirs, other);
    await Promise.all([first.reload(), second.reload()]);
    await first.getByText(mine, { exact: true }).waitFor();
    await second.getByText(theirs, { exact: true }).waitFor();
    const [ofFirst, ofSecond] = [await first.content(), await second.content()];
    check("Settings of e2e does not show the secret of e2e-2", !ofFirst.includes(theirs));
    check("Settings of e2e-2 does not show the secret of e2e", !ofSecond.includes(mine));
    check("Settings shows no value of a secret", ![...forms, other].some((form) => ofFirst.includes(form) || ofSecond.includes(form)));
    await Promise.all([first.context().close(), second.context().close()]);

    const address = `https://api.github.com/repos/${PRIVATE}`;
    const { status: seen } = await fetch(address, { headers: process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {} });
    check("The other repository of this check is private", seen === 404, `GitHub answers ${seen} to who has no access`);

    const thread = await printedBy(await begin(commandsFor({ mine, theirs })));
    const { said } = thread;
    checkProxy(check, thread);

    const has = said("digest") === createHash("sha256").update(value).digest("hex");
    check("A command has the secret of its person", has);
    const printed = ["plain", "base64", "url"].map((word) => `${word} ${said(word)}`).join(", ");
    check("A printed secret shows as [redacted], also in base64 and as in a URL", printed === "plain [redacted], base64 [redacted], url [redacted]", has ? printed : "The command did not have it");
    const views = await Promise.all(people.map((cookies) => fetch(`${site}/api/threads/${thread.id}`, { headers: { Cookie: cookies.map((cookie) => `${cookie.name}=${cookie.value}`).join("; ") } })));
    const page = await views[0].text();
    check("The page of the thread hides the secret", views[0].ok && page.includes("[redacted]") && !forms.some((form) => page.includes(form) || thread.shown.includes(form)));

    check("A thread of e2e does not have the secret of e2e-2", said("of-another") === "", said("of-another"));
    check("An ordinary thread has no session of the test people", said("session") === "", said("session"));
    const accounts = await query("select count(*) from public.claude_accounts c join public.people u on u.user_id = c.owner_id where u.email = :'second';", { second: E2E_2 });
    check(
      "e2e-2 cannot open the thread of e2e that has its secret",
      views[1].status === 404,
      `HTTP ${views[1].status}. Not checked: a command of e2e-2 on a machine, because e2e-2 has ${accounts} Claude accounts and is given none. Its settings and this thread are what was checked`,
    );

    await checkEnvironment(check, thread, begin);
  } finally {
    await removeSecrets();
    const left = await leftOf();
    check("The secrets of the check are deleted", left === "0", `${left} left`);
  }
}
