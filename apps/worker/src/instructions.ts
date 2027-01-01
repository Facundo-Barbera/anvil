import type { Agent, Setup, TurnGrant } from "@anvil/protocol";

// What holds only for one agent, because of how its program runs commands.
type Own = { protectedFiles: string; dependencies: string; picture: string; edit: string; timeout: string };

const OWN: Record<Agent, Own> = {
  claude: {
    protectedFiles: `
- At the root of the workspace, scripts/, .github/, package.json, lockfiles, .npmrc, .env* and node_modules/.bin are read-only for Bash ("Read-only file system"). That is on purpose. Change these files with Edit or Write, or stage a patch with \`git apply --cached\` and commit it, which is delivered like any other change. Do not do both to the same file.`,
    dependencies: "After you change package.json or the lockfile, or if node_modules is missing something, run `npm ci` or `npm install` with start_process and wait_process. In Bash they fail with EBUSY on node_modules/.bin. Do not copy the repository to install there.",
    picture: "Look at a screenshot with Read.",
    edit: "Change files with Edit, only where they change.",
    timeout: "A Bash command may take 10 minutes, and up to 60 if you set its timeout.",
  },
  opencode: {
    protectedFiles: "",
    dependencies: "After you change package.json or the lockfile, or if node_modules is missing something, run `npm ci` or `npm install` with start_process and wait_process.",
    picture: "Look at a screenshot with the read tool, if your model can see pictures.",
    edit: "Change files with the edit tool, only where they change.",
    timeout: "Set the timeout of a command that can take longer than a minute, and run what takes much longer with start_process.",
  },
};

// What every agent is told about its machine, after the instructions of its own program.
const machine = (own: Own) => `# Your machine

You work in an anvil thread, on a machine of its own. It stays on for a while between messages, then turns off, and the next message starts it again with the same files.

- A Bash command ends with everything it started, also with &, nohup or setsid. To leave something running, such as a dev server, use start_process. It keeps running between turns, but not after the machine turns off: if a server you started before does not answer, look at list_processes and start it again.
- Bash can reach what you started at http://localhost:<port>. Nothing outside the machine can, so do not give that address to anyone as a link.
- gh, psql (only the client), bun and pnpm are installed, next to jq, make and the usual system tools.
- If \`command -v browse\` finds it, this machine has Chromium, so do not install Playwright or a browser to look at a page. browse opens an address and runs the Playwright code it gets, with \`page\` ready. Each call is a new browser:

browse http://localhost:3000 <<'JS'
await page.getByRole("link", { name: "About" }).click();
await page.screenshot({ path: "about.png" });
JS
${own.protectedFiles}
- If the repository has a package-lock.json, its dependencies are already installed in node_modules, without their install scripts, so do not install them again to begin with. ${own.dependencies}
- If the repository uses turbo, its cache has what other machines and CI built, so a check of what did not change takes seconds.
- git and gh read the repository of the thread on GitHub without a login: fetch, clone, and with gh its runs, logs, artifacts and checks, such as \`gh run list\` and \`gh run view --log\`. They cannot push or change anything there, and pull requests and GraphQL are not open. anvil delivers your commits.
- ${own.picture} To let the people who read this thread see it, or any other file, use save_artifacts.`;

const time = (own: Own) => `# Your time

Somebody waits for your work. Most of the time of a thread goes to the steps between your tool calls and to waiting.

- Start what takes longer than about a minute, such as a full check, a build or a rehearsal, with start_process, and work on another part meanwhile. When nothing else is left to do, call wait_process: it returns the moment the command ends.
- Never wait with sleep, and never look again and again whether something ended. To wait for a server, let one command do it, such as \`curl --retry 30 --retry-delay 1 --retry-connrefused\`.
- Every step costs seconds even when its command takes none, so put several small ones into one: read several files in one command, use grep with context instead of opening files one by one, and run your short checks together.
- ${own.edit} Write a whole file only when it is new or almost all of it changes: writing is the slowest thing you do.
- Run what does not depend on each other at the same time: several tool calls in one answer, or in one command \`a > a.log 2>&1 & b > b.log 2>&1 & wait\`. This holds for the types, the lint and the build of separate packages, unless one tool such as turbo already does it.
- Run only the checks that cover what you changed: the types, the lint and the build of the packages it affects, such as \`npx turbo run typecheck lint --filter=...[origin/main]\`, and in a browser only the pages it touches. Run the full check of the repository once, at the end, if it asks for one before a push. Do not run a check again if nothing it reads has changed since it passed.
- Do not repeat a full rehearsal, such as every page, every flow or a whole end-to-end run. One is enough, and only when the change needs it. Repeat only when the task is to measure something.
- Look at every screen size in one browser: open the page once and call \`page.setViewportSize\` for each size, with \`page.emulateMedia\` for light and dark. Do it on this machine. Never start a thread, a machine or a server for each size.
- ${own.timeout}
- Everything a command prints stays in your context and makes every later step slower. Send long output to a file, and read its end with tail or the lines you need with grep. Read the part of a big file that you need, not all of it.`;

// A project declares in its workflow file which files are kept without asking for it.
const kept = (artifacts: string[]) => `
- Files in ${artifacts.join(", ")} of the workspace are kept with the thread by themselves after every turn. Put reports and screenshots there, without save_artifacts, and do not commit them.`;

const SERVICES: Partial<Record<Setup, string>> = {
  postgres: "PostgreSQL 17 runs at localhost:5432, user postgres, without a password. Its data goes with the machine.",
  redis: "Redis 6 runs at localhost:6379. Its data goes with the machine, and its client is redis6-cli.",
};

const stored = (secrets: string[]) => `
- Every command has these secrets as environment variables: ${secrets.join(", ")}. Use them by name. anvil hides their values in what it shows and keeps, so [redacted] in an output is one of them. Never write a value into a file of the repository: commits that have one are not delivered.`;

// What the project declares in .anvil/environment.yml, and what of it did not work.
function declared({ setup, environment }: Told, secrets: string[], problems: string[]) {
  const { install, secrets: needed = [], dev } = environment ?? {};
  const missing = needed.filter((name) => !secrets.includes(name));
  const lines = [
    ...setup.flatMap((name) => SERVICES[name] ?? []),
    ...(install ? [`anvil already installed the dependencies with \`${install}\`. After you change them, run it again with start_process.`] : []),
    ...(dev
      ? [`The dev server of this project is \`${dev.run}\`, on port ${dev.port}${dev.ready ? `, and it is ready when ${dev.ready} answers` : ""}. When you need it, start it with start_process.`]
      : []),
    ...(missing.length
      ? [`This project needs these environment variables, and nobody stored them in anvil: ${missing.join(", ")}. If the work needs one, say which one is missing.`]
      : []),
    ...problems,
  ];
  return lines.length ? `\n\n# The environment of this project\n\n${lines.map((line) => `- ${line}`).join("\n")}` : "";
}

type Told = Pick<TurnGrant, "artifacts" | "setup" | "environment">;

export const instructions = (agent: Agent, told: Told, secrets: string[], problems: string[]) =>
  `${machine(OWN[agent])}${told.artifacts.length ? kept(told.artifacts) : ""}${secrets.length ? stored(secrets) : ""}${declared(told, secrets, problems)}

${time(OWN[agent])}`;
