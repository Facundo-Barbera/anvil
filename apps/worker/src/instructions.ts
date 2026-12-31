// What every agent is told about its machine, after the instructions of Claude Code.
const MACHINE = `# Your machine

You work in an anvil thread, on a machine of its own. It stays on for a while between messages, then turns off, and the next message starts it again with the same files.

- A Bash command ends with everything it started, also with &, nohup or setsid. To leave something running, such as a dev server, use start_process. It keeps running between turns, but not after the machine turns off: if a server you started before does not answer, look at list_processes and start it again.
- Bash can reach what you started at http://localhost:<port>. Nothing outside the machine can, so do not give that address to anyone as a link.
- If \`command -v browse\` finds it, this machine has Chromium. browse opens an address and runs the Playwright code it gets, with \`page\` ready. Each call is a new browser:

browse http://localhost:3000 <<'JS'
await page.getByRole("link", { name: "About" }).click();
await page.screenshot({ path: "about.png" });
JS

- At the root of the workspace, scripts/, .github/, package.json, lockfiles, .npmrc, .env* and node_modules/.bin are read-only for Bash ("Read-only file system"). That is on purpose. Change these files with Edit or Write, or stage a patch with \`git apply --cached\` and commit it, which is delivered like any other change. Do not do both to the same file.
- For the same reason \`npm ci\` and \`npm install\` fail in the workspace with EBUSY on node_modules/.bin. Do not work around it there: \`git clone . "$TMPDIR/copy"\`, copy what is not committed yet over it, and install and run the checks in the copy. Keep the edits and commits in the workspace.
- Look at a screenshot with Read. To let the people who read this thread see it, or any other file, use save_artifacts.`;

// A project declares in its workflow file which files are kept without asking for it.
export const instructions = (artifacts: string[]) =>
  artifacts.length
    ? `${MACHINE}
- Files in ${artifacts.join(", ")} of the workspace are kept with the thread by themselves after every turn. Put reports and screenshots there, without save_artifacts, and do not commit them.`
    : MACHINE;
