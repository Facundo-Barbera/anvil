import type { WantedModel } from "@anvil/protocol";
import { TEST_SESSION } from "@/lib/access";
import { ORIGIN } from "@/lib/mcp/links";
import type { PlanSpec } from "./spec";
import { isSmall, namesStep, splitChecks, streamsOf, wavesOf, type Stream } from "./streams";

type FlowOfPlan = {
  threadId: string;
  version: number;
  spec: PlanSpec;
  // What the owner wrote when they approved it.
  note: string | null;
  // The file with the rules of the repository, if it has one.
  rules: string | null;
  toDefaultBranch: boolean;
  // The jobs that release the default branch by themselves, as GitHub names them. Empty without a release that is known.
  releases: string[];
  // What checks a commit on a machine before it goes to the default branch. Null if the project names nothing that does.
  commands: string[] | null;
};

const quoted = (value: unknown) => JSON.stringify(value);

// A text as code. One of several lines is a list of them, so that a person can read and edit it.
const written = (text: string, indent = "") => {
  const lines = text.split("\n");
  return lines.length === 1 ? quoted(text) : `[\n${lines.map((line) => `${indent}  ${quoted(line)},`).join("\n")}\n${indent}].join("\\n")`;
};

const bullets = (items: string[]) => items.map((item) => `- ${item}`).join("\n");
const part = (title: string, text: string) => (text ? [`# ${title}\n\n${text}`] : []);
const jobOf = (number: number) => `stream-${number}`;
const changing = (work: Stream[]) => work.filter(({ changes }) => changes !== null);

// What holds for every change, next to what the plan says of each step.
const ALWAYS = [
  "What was asked for works, and what worked before still does",
  "What fails says why",
  "After a cancel or another try, everything is as it should be",
  "What is shown is true, and every screen says the same",
  "What is created for a moment is cleaned up",
  "The rules of the project are kept",
];

const ANSWER = [
  "Call set_outputs with these, also if you did before, and then write what you did and what you saw:",
  '- "verdict": "pass"; "defect" if a finding blocks; or "could_not_verify" if nothing blocks but you could not check something you have to, such as for a missing session, account or data. Never set "missing_access": this says it.',
  '- "findings": a list with everything you found, empty if there is nothing. Each has "id", a short name that stays the same in later rounds; "criterion", what it breaks; "part", the number of the step that made it; "blocks"; and "evidence", with the file and line or what you did and saw.',
  '- "blocks" is true only for a criterion that is not met, something that worked and no longer does, lost data or a security problem. Everything else is false and is kept for later.',
  '- "not_checked": a list of what you could not check, each with why and what is missing for it.',
].join("\n");

// The sections of details that name a step by its number or its title are only for that step. The others are for all.
function detailsFor(spec: PlanSpec, stream: Stream) {
  const steps = spec.steps.map((step, index) => ({ number: index + 1, title: step.title }));
  return (spec.details ?? []).filter((section) => namesStep(section.title, stream) || !steps.some((step) => namesStep(section.title, step)));
}

function sharedOf({ spec, version, note, rules }: FlowOfPlan) {
  return [
    `# The approved plan: ${spec.title} (version ${version})\n\n${spec.goal.summary}\n\nOut of scope: ${spec.goal.out_of_scope}`,
    ...part("All its steps", spec.steps.map(({ title }, index) => `${index + 1}. ${title}`).join("\n")),
    ...part("Its risks", bullets(spec.risks.map(({ risk, way_back }) => `${risk} (way back: ${way_back ?? "none"})`))),
    ...part("What was decided with the approval", bullets(spec.questions.map(({ question, recommendation }) => `${question} ${recommendation}`))),
    ...part("What the owner wrote with the approval, which wins over the plan", note ?? ""),
    ...part("The rules of the project", rules ?? ""),
  ].join("\n\n");
}

const taskOf = (spec: PlanSpec, stream: Stream) =>
  [
    `# Your step: ${stream.number}. ${stream.title}\n\n${stream.changes === null ? "Change nothing in the repository." : `What it changes: ${stream.changes}`}\n\nHow it is checked: ${stream.check}`,
    ...detailsFor(spec, stream).map(({ title, text }) => `# ${title}\n\n${text}`),
  ].join("\n\n");

// What each thread of the flow works with, by the name of its step.
export type StepModels = Record<string, WantedModel>;

// One without a model uses the one that was chosen for the work.
function modelsOf(work: Stream[]): StepModels {
  const small: WantedModel = { model: "sonnet" };
  return {
    ...Object.fromEntries(work.map(({ number, simple, changes }) => [`${jobOf(number)}/work`, isSmall({ simple, changes }) ? small : {}])),
    ...(work.some(({ changes }) => changes !== null) ? { "integrate/merge": {}, "review/review": {} } : {}),
    "verify/verify": small,
  };
}

const modelsCode = (models: StepModels) =>
  `default: {\n${Object.entries(models).map(([step, model]) => `        ${quoted(step)}: ${quoted(model)},`).join("\n")}\n      }`;

// The script with other models. Null when somebody wrote that part of it in another way, so that it has to be edited by hand.
export function changeModels(source: string, from: StepModels, to: StepModels) {
  const parts = source.split(modelsCode(from));
  return parts.length === 2 ? parts.join(modelsCode(to)) : null;
}

function streamCode(spec: PlanSpec, stream: Stream) {
  const { number, title, needs, changes, owner_decides: decision } = stream;
  const options = [
    `title: ${quoted(title)}`,
    `access: ${quoted(changes === null ? "read" : "write")}`,
    `uses: context.input.models[${quoted(`${jobOf(number)}/work`)}]`,
    ...(decision ? [`decision: ${quoted({ ask: decision.question, choices: decision.choices, for: "owner" })}`] : []),
  ];
  return `    ${quoted(jobOf(number))}: {
${needs.length ? `      needs: ${quoted(needs.map(jobOf))},\n` : ""}      run: (context) => work(context, { ${options.join(", ")}, task: TASKS[${number}] }),
    },`;
}

// The jobs that end in the integration: every one that changes something, for its commit and its branch, and every one that
// no other waits for. One that only reads and has others after it passed on all it had.
const joined = (work: Stream[]) =>
  work.filter(({ number, changes }) => changes !== null || !work.some(({ needs }) => needs.includes(number))).map(({ number }) => jobOf(number));

// Where every gate sends the work back to. In the first round the steps just made it. After that each finding goes on in the
// thread that made the part it is about, and all of them work at the same time.
const fixing = (names: string[]) => `    parts: {
      needs: ${quoted(names)},
      async run({ needs, thread, step, round, feedback, findings, escalate }) {
        const branches = Object.values(needs).flatMap((need) => need.branch ?? []);
        if (round === 1) return { outputs: { commits: carried(needs), branches, answers: [] } };
        if (!Object.keys(PARTS).length) throw new Error(\`The steps changed nothing, so nobody can fix what came back:\\n\${feedback}\`);
        const owned = await ownedBy(findings.length ? findings : [feedback], needs, step);
        const fixes = await Promise.all([...owned].map(async ([number, own]) => {
          const fix = await thread(\`part-\${number}-fix\`, {
            continue: needs[\`stream-\${number}\`].thread_id,
            access: "write",
            prompt: [
              \`The work of all the steps was put together and checked, and this came back to your step:\\n\${own.map(worded).join("\\n")}\`,
              \`First bring everything into your branch: git fetch origin \${now.on} && git merge \${now.commit}. It has your work and that of the others.\`,
              "Then fix all of it. If something is no defect, leave it as it is and say why in your answer: whoever checks it reads that.",
              "Other threads fix what came back to their steps at the same time, so change only what yours needs. Run the checks that cover it, and commit.",
              ...(escalate ? ["An earlier round came back with the same, so look for another cause and go another way."] : []),
              "Do not push and do not open a pull request. The flow does that.",
              \`All that came back, also to the others:\\n\${feedback}\`,
            ].join("\\n\\n"),
          });
          return { commit: madeBy(fix).commit, answer: \`Step \${number}: \${fix.response}\` };
        }));
        return { outputs: { commits: fixes.flatMap(({ commit }) => commit ?? []), branches, answers: fixes.map(({ answer }) => answer) } };
      },
    },`;

// Code merges the work on a branch that all rounds share, and only what conflicts needs a thread.
const integration = (title: string, toDefaultBranch: boolean) => `    integrate: {
      needs: ["parts"],
      permissions: { github: ["contents:write"] },
      async run({ input, needs, thread, step, previousThreadId }) {
        const { commits, branches } = needs.parts;
        if (!commits.length && !now.commit) return { outputs: { commit: null, branches } };
        const { outputs } = await step("combine", async ({ github }) => {
          let { base, work, commit } = now;
          if (!base) {
            base = commit = await headOf(github, await github.defaultBranch());
            work = \`anvil-work/\${commits[0].slice(0, 12)}-parts\`;
            // A pass that stopped in the middle can have left one.
            await github.change({ kind: "delete-branch", branch: work });
            await github.change({ kind: "create-branch", branch: work, commit: base });
          }
          const conflicts = [];
          for (const next of commits) {
            const merged = await github.change({ kind: "merge-into-branch", branch: work, commit: next });
            if (merged.refused) conflicts.push(next);
            else commit = merged.commit;
          }
          return { outputs: { base, work, commit, conflicts } };
        });
        const { base, work, conflicts } = outputs;
        let { commit } = outputs;
        if (conflicts.length) {
          const merged = await thread("merge", {
            ...(previousThreadId ? { continue: previousThreadId } : { title: ${quoted(`Put together: ${title}`)}, ...input.models["integrate/merge"] }),
            access: "write",
            prompt: [
              "You put together the work of the steps of a plan, as one step of a flow. Some of it conflicts.",
              \`First bring what is together already into your branch: git fetch origin \${work} && git merge \${commit}. Then merge these commits into it, one after the other. If one is not in this clone, git fetch origin brings it. Keep what each side does, and commit the result:\\n\${listed(conflicts)}\`,
              "Then run the checks of the project, and fix only what the merge broke.",
              "Do not push and do not open a pull request. The flow does that.",
              ...(previousThreadId ? [] : [PLAN]),
            ].join("\\n\\n"),
          });
          const solved = pushed(merged);
          now.branches.push(solved.branch);
          commit = (await step("combine-solved", async ({ github }) => {
            let last;
            for (const next of [solved.commit, ...conflicts]) {
              last = await github.change({ kind: "merge-into-branch", branch: work, commit: next });
              if (last.refused) throw new Error(\`Thread \${merged.thread_id} did not put \${next} together with the rest\`);
            }
            return { outputs: { commit: last.commit } };
          })).outputs.commit;
        }
        Object.assign(now, { base, work, commit, on: work });
        return { outputs: { commit${toDefaultBranch ? "" : ": commit === base ? null : commit"}, branch: work, branches: [...new Set([...branches, work, ...now.branches])] } };
      },
    },`;

// Looks at the whole at once, in the same thread in every round, next to the checks that need no judgment.
const reviewing = (title: string, commands: string[] | null) => `    review: {
      needs: ["parts", "integrate"],
      on_fail: { goto: "parts" },
      async run({ input, needs, thread, wait, round, history, previousThreadId }) {
        const { commit, branch } = needs.integrate;
        if (!commit) return { outputs: { passed: true } };
        const before = now.reviewed;
        now.reviewed = commit;
        const others = history.filter((said) => said.round === round - 1 && said.job !== "review" && !said.passed).map(({ job, feedback }) => \`\${job}: \${feedback}\`);
        const prompt = previousThreadId
          ? [
              \`What came back was worked on. The result is commit \${commit}: git fetch origin \${branch} && git checkout --detach \${commit}. What changed since your last look: git diff \${before} \${commit}.\`,
              ...(others.length ? [\`This came back from others, and was worked on too:\\n\${others.join("\\n\\n")}\`] : []),
              ...(needs.parts.answers.length ? [\`What the steps said:\\n\\n\${needs.parts.answers.join("\\n\\n---\\n\\n")}\`] : []),
              "Look only at your findings that are open and at what changed. A finding that was declined with a good reason is closed. Something else in the older code only blocks if it is serious.",
              "Name again every finding that is still open, also those that do not block.",
              ANSWER,
            ]
          : [
              "You review the work of all the steps of a plan together, before it goes anywhere, as one step of a flow. Change nothing in the repository.",
              \`It is commit \${commit}: git fetch origin \${branch} && git checkout --detach \${commit}. What changed: git diff \${now.base} \${commit}.\`,
              "Answer every criterion now and name everything you find at once, because the next round only looks at what is open and at what changed.",
              "The checks of the project run next to you, so do not repeat them. What needs a release or production is checked after it landed, so it is no finding and nothing that you could not verify. That the default branch moved is no finding either.",
              CHECKS,
              ${quoted(`# What always has to hold\n\n${bullets(ALWAYS)}`)},
              ANSWER,
              PLAN,
            ];
        return judged("review", { thread, wait }, { title: ${quoted(`Review: ${title}`)}, ...input.models["review/review"] }, previousThreadId, prompt);
      },
    },${
  commands
    ? `
    checks: {
      needs: ["integrate"],
      on_fail: { goto: "parts" },
      uses: "anvil/command",
      with: ({ needs }) => ({ run: needs.integrate.commit ? COMMANDS : ["true"] }),
    },`
    : ""
}`;

// From the integration to the default branch. The commit goes there without a pull request, so its CI is the one of that
// branch. If the branch moved, pushMain checks both together first.
const landing = (releases: string[], commands: string[] | null) => `    land: {
      needs: ${quoted(["integrate", "review", ...(commands ? ["checks"] : [])])},
      permissions: { github: ["contents:write"] },
      async run({ needs, step }) {
        if (!needs.integrate.commit) return { outputs: { commit: null } };
        const landed = await pushMain({ step }, { commit: needs.integrate.commit });
        // What comes back from here on is fixed on top of what landed.
        Object.assign(now, { commit: landed.outputs.commit, on: landed.outputs.branch });
        return landed;
      },
    },
    ci: {
      needs: ["land"],
      on_fail: { goto: "parts" },
      async run({ needs, step, wait }) {
        const { branch } = needs.land;
        let { commit } = needs.land;
        if (!commit) return { outputs: { commit } };
        const look = async (name) => (await wait(name, { event: "github.checks", match: { sha: commit } })).outputs.checks;
        // The checks of a release are on the same commit, and the job after this one reads them.
        const failedIn = (checks) => checks.filter(({ name, conclusion }) => !PASSED.includes(conclusion) && !isRelease(name));
        let checks = await look("checks");
        // A newer commit can cancel the run of this one. It contains this one, so its checks count.
        for (let turn = 1; failedIn(checks).length && failedIn(checks).every(({ conclusion }) => conclusion === "cancelled"); turn++) {
          const { outputs: newest } = await step(\`newer-\${turn}\`, async ({ github }) => ({ outputs: { commit: await headOf(github, branch) } }));
          if (newest.commit === commit) throw new Error(\`CI was canceled for \${commit}, and \${branch} has nothing newer\`);
          commit = newest.commit;
          checks = await look(\`checks-newer-\${turn}\`);
        }
        const failed = failedIn(checks);
        if (!failed.length) return { outputs: { passed: true, commit, checks } };
        // One that was canceled next to these has nothing to fix.
        const broken = failed.filter(({ conclusion }) => conclusion !== "cancelled");
        const feedback = \`CI did not pass for \${commit}, which is on \${branch}:\\n\${broken.map((check) => check.feedback).join("\\n\\n")}\`;
        const summary = \`CI did not pass: \${broken.map(({ name, conclusion }) => \`\${name}: \${conclusion}\`).join(", ")}\`;
        return { outputs: { passed: false, commit, checks, findings: broken.flatMap(({ findings }) => findings), feedback, summary } };
      },
    },${
  releases.length
    ? `
    release: {
      needs: ["land", "ci"],
      async run({ needs, step, wait }) {
        const { branch } = needs.land;
        let { commit } = needs.ci;
        if (!commit) return { outputs: { commit } };
        // It starts after CI, and maybe for a newer commit, so each turn looks at every head of the branch seen so far.
        const heads = [commit];
        for (let turn = 1; ; turn++) {
          await wait(\`wait-\${turn}\`, { event: "github.checks", match: { sha: commit } });
          const { outputs } = await step(\`look-\${turn}\`, async ({ github }) => {
            const head = await headOf(github, branch);
            const found = [];
            for (const sha of new Set([head, ...heads])) {
              const { check_runs: runs } = await github.read(\`commits/\${sha}/check-runs?per_page=100\`);
              found.push({ commit: sha, checks: runs.filter(({ name }) => isRelease(name)).map(({ name, status, conclusion, html_url: url }) => ({ name, status, conclusion, url })) });
            }
            return { outputs: { head, found } };
          });
          const { head, found } = outputs;
          const isOver = ({ checks }) => checks.every(({ status }) => status === "completed") && RELEASE.every((job) => checks.some(({ name }) => isJob(job, name)));
          const has = ({ checks }, ...conclusions) => checks.some(({ conclusion }) => conclusions.includes(conclusion));
          // A job that was skipped can mean that it left the work to the release of a newer commit.
          const released = found.find((one) => isOver(one) && has(one, "success") && one.checks.every(({ conclusion }) => PASSED.includes(conclusion)) && (one.commit === head || !has(one, "skipped")));
          if (released) return { outputs: released };
          const failed = found.find((one) => isOver(one) && one.checks.some(({ conclusion }) => ![...PASSED, "cancelled"].includes(conclusion)));
          const open = found.find(({ checks }) => checks.some(({ status }) => status !== "completed"));
          if (failed && !open) throw new Error(\`The release did not pass for \${failed.commit}:\\n\${failed.checks.map(({ name, conclusion, url }) => \`\${name}: \${conclusion} \${url ?? ""}\`).join("\\n")}\`);
          if (!heads.includes(head)) heads.push(head);
          commit = open?.commit ?? head;
        }
      },
    },`
    : ""
}`;

// From the integration to a pull request, which is opened once the review and CI passed. Another round adds to the same one.
const proposal = (title: string) => `    ci: {
      needs: ["integrate"],
      permissions: { github: ["contents:write", "pull_requests:write"] },
      on_fail: { goto: "parts" },
      async run({ needs, step, wait }) {
        const { commit } = needs.integrate;
        if (!commit) return { outputs: { commit } };
        try {
          await checkCommit({ step, wait }, { commit });
        } catch (error) {
          if (!String(error.message).startsWith("CI did not pass")) throw error;
          return { outputs: { passed: false, commit, feedback: error.message, findings: error.findings } };
        }
        return { outputs: { passed: true, commit } };
      },
    },
    propose: {
      needs: ["integrate", "review", "ci"],
      permissions: { github: ["pull_requests:write"] },
      async run({ needs, step }) {
        const { commit, branch } = needs.integrate;
        if (!commit) return { outputs: { commit } };
        const { outputs } = await openPr({ step }, { branch, title: ${quoted(title)}, body: ABOUT });
        return { outputs: { ...outputs, commit } };
      },
    },`;

// Once nobody can need them for another round. The branch of a pull request stays.
const cleaning = (toDefaultBranch: boolean) => `    clean: {
      needs: ["integrate", "verify"],
      permissions: { github: ["contents:write"] },
      run({ needs, step }) {
        const branches = needs.integrate.branches${toDefaultBranch ? "" : ".filter((branch) => !needs.integrate.commit || branch !== needs.integrate.branch)"};
        return branches.length ? discard({ step }, { branches }) : { outputs: {} };
      },
    },`;

// How the last check reads GitHub, and signs in when it checks anvil itself. A relaunch also says it to one that was
// written before this was part of it.
export const READS_GITHUB = [
  "Read GitHub Actions runs and their logs with gh, such as gh run list and gh run view --log. On the machine it goes through the git and gh proxy of anvil. Never look for, ask for or expect a GitHub token: no token is on the machine.",
  `If the variable ${TEST_SESSION} is set, it opens signed-in sessions of the test account of anvil while you work. Do every check that needs somebody signed in with it, and do not look for an AWS profile or the e2e token. It is hidden like a secret: never print it or the cookies, and never pass it as an argument of a command. Without the variable, this project has no such account.`,
  `In the code of browse, sign in first: await context.request.post("${ORIGIN}/api/e2e/session", { headers: { Authorization: "Bearer " + process.env.${TEST_SESSION} } }); then page.goto opens any page signed in. Each call of browse is a new browser, so each one signs in.`,
  `With curl: umask 077; printf 'header = "Authorization: Bearer %s"\\n' "$${TEST_SESSION}" | curl --config - -sS -o /dev/null -w '%{http_code}\\n' -c "$TMPDIR/session.cookies" -X POST ${ORIGIN}/api/e2e/session. It prints 200, and curl -b "$TMPDIR/session.cookies" is then signed in. Delete that file at the end.`,
  "That address with ?person=2 signs in the second test account, which has to see nothing of the first. Delete the secrets and stop the threads and flows that you make in these accounts.",
].join("\n");

// Whether the product does what the plan says needs judgment. What GitHub says about it is known by now.
function verification(title: string, toDefaultBranch: boolean, releases: string[]) {
  const last = !toDefaultBranch ? "propose" : releases.length ? "release" : "ci";
  const landed = releases.length
    ? "`Commit ${commit} is on the default branch. Its CI passed and its release ended.`"
    : "`Commit ${commit} is on the default branch, and its CI passed. If the project has a release, wait until the one that contains this commit ended. It has to be green.`";
  return `    verify: {
      needs: ${quoted(toDefaultBranch ? ["land", last] : [last])},
      on_fail: { goto: "parts" },
      async run({ input, needs, thread, wait, previousThreadId }) {
        const { commit, url } = needs.${toDefaultBranch ? "land" : last};
        const landed = commit ? ${toDefaultBranch ? landed : "`Commit ${commit} is in the pull request ${url}, and its CI passed.`"} : "The steps changed nothing in the repository.";
        const prompt = previousThreadId
          ? [\`What you found was fixed. \${landed}\`, "Check again only what was open and what the fix changed, in the same way as before.", ANSWER]
          : [
              "You check the result of a plan, as the last step of a flow. Change nothing in the repository.",
              landed,
              ${toDefaultBranch ? `"Then use the real product as a person does, where it runs in production, and check what follows. Reading the code is not enough."` : `"Then run the product from that commit, use it as a person does, and check what follows. Reading the code is not enough."`},
              CHECKS,
              ${quoted(READS_GITHUB)},
              "Something is only a defect if it happens again when you repeat it, and while the product itself is healthy.",
              ANSWER,
              PLAN,
            ];
        const { outputs } = await judged("verify", { thread, wait }, { title: ${quoted(`Check: ${title}`)}, ...input.models["verify/verify"] }, previousThreadId, prompt);
        return { outputs: { ...outputs, commit, url: url ?? null } };
      },
    },`;
}

function stepsCode(work: Stream[], { toDefaultBranch, releases, commands }: FlowOfPlan) {
  const entry = (names: Record<string, string>, sometimes = false) => `    { names: ${quoted(names)}${sometimes ? ", sometimes: true" : ""} },`;
  const waves = wavesOf(work).flatMap((wave) => {
    const decided = wave.filter(({ owner_decides }) => owner_decides);
    return [
      ...(decided.length ? [entry(Object.fromEntries(decided.map(({ number, title }) => [`${jobOf(number)}/decide`, `Your decision: ${title}`])))] : []),
      entry(Object.fromEntries(wave.map(({ number, title }) => [`${jobOf(number)}/work`, title]))),
    ];
  });
  const changes = work.some((stream) => stream.changes !== null);
  return [
    ...waves,
    ...(changes
      ? [
          entry({ "parts/owners": "Find whose work came back" }, true),
          entry(Object.fromEntries(changing(work).map(({ number, title }) => [`parts/part-${number}-fix`, `Fix: ${title}`])), true),
          entry({ "integrate/combine": "Put the steps together" }),
          entry({ "integrate/merge": "Solve the conflicts" }, true),
          entry({ "integrate/combine-solved": "Put the solved conflicts together" }, true),
          entry({ "review/review": "Review all of it", ...(toDefaultBranch && commands ? { "checks/run": "Run the checks" } : {}) }),
          entry({ "review/missing": "What the review could not check" }, true),
          entry({ "review/review-again": "Review only that again" }, true),
          ...(toDefaultBranch
            ? [
                entry({ "land/push-main": "Push to the default branch" }),
                entry({ "ci/checks": "Wait for CI" }),
                entry({ "ci/newer": "Look for a newer commit" }, true),
                entry({ "ci/checks-newer": "Wait for CI of a newer commit" }, true),
                ...(releases.length ? [entry({ "release/wait": "Wait for the release" }), entry({ "release/look": "Read how the release ended" })] : []),
              ]
            : [
                entry({ "ci/stage-commit": "Send it to the checks" }),
                entry({ "ci/ci": "Wait for CI" }),
                entry({ "ci/unstage-commit": "Clean up the checks" }),
                entry({ "propose/open-pr": "Open the pull request" }),
              ]),
        ]
      : []),
    entry({ "verify/verify": toDefaultBranch ? "Check it in production" : "Check the result" }),
    entry({ "verify/missing": "What the check could not verify" }, true),
    entry({ "verify/verify-again": "Check only that again" }, true),
    ...(changes ? [entry({ "clean/discard": "Delete the work branches" })] : []),
  ].join("\n");
}

// What the jobs after the integration read on GitHub.
const landingCode = (releases: string[]) => `
const PASSED = ["success", "neutral", "skipped"];
// The jobs of the release. One of a matrix has its values after its name.
const RELEASE = ${quoted(releases)};
const isJob = (job, name) => \`\${name} \`.startsWith(\`\${job} \`);
const isRelease = (name) => RELEASE.some((job) => isJob(job, name));
`;

// The plan as the script of a recipe. From here on it is a recipe like every other one: it is stored with its versions,
// and whoever wants another flow edits it. The input plan says which plan it came from.
export function flowSource(plan: FlowOfPlan) {
  const { spec, threadId, version, toDefaultBranch, releases } = plan;
  const { work, checks } = splitChecks(streamsOf(spec));
  // A plan without changes has nothing that checks can be about, and CI checks what goes to a pull request.
  const commands = toDefaultBranch && changing(work).length ? plan.commands : null;
  const checked = [
    `# What has to work\n\n${bullets([...work.map(({ number, title, check }) => `Step ${number}, ${title}: ${check}`), ...checks.map(({ title, check }) => `${title}: ${check}`)])}`,
    ...checks.flatMap(({ owner_decides: decision }) => (decision ? [`Leave this decision to the owner, and name it in your answer: ${decision.question}`] : [])),
  ].join("\n\n");
  return `import { ${[...(toDefaultBranch ? [] : ["checkCommit"]), "discard", ...(toDefaultBranch ? [] : ["openPr"]), "pushed", ...(toDefaultBranch ? ["pushMain"] : [])].join(", ")} } from "anvil";

// Made from version ${version} of the plan of thread ${threadId}.

const ABOUT = ${written(`${spec.title}\n${spec.goal.summary}`)};

// What every step reads after its own part.
const PLAN = ${written(sharedOf(plan))};

// The part of the plan for each step.
const TASKS = {
${work.map((stream) => `  ${stream.number}: ${written(taskOf(spec, stream), "  ")},`).join("\n")}
};

const CHECKS = ${written(checked)};

// How every thread that checks something answers.
const ANSWER = ${written(ANSWER)};
${commands ? `\n// The checks of the project, on a machine without an agent.\nconst COMMANDS = ${JSON.stringify(commands, null, 2)};\n` : ""}
// The steps that change something, by their number. What comes back goes to the thread of one of them.
const PARTS = ${quoted(Object.fromEntries(changing(work).map(({ number, title }) => [number, title])))};

// What is together so far: the commit, the branch that has it, the one it is merged on, where that started, and the commit
// that was reviewed last. The script runs again from its first line every time, so this is always the same at the same place.
const now = { commit: null, on: null, work: null, base: null, reviewed: null, branches: [] };

// The work of the jobs before this one. One that made no commit passes on what it got.
const carried = (needs) => [...new Set(Object.values(needs).flatMap(({ commits }) => commits))];
const listed = (commits) => commits.map((commit) => \`- \${commit}\`).join("\\n");
const headOf = async (github, branch) => (await github.read(\`git/ref/heads/\${branch}\`)).object.sha;
const worded = ({ id, criterion, evidence, ...rest }) => \`- \${[id, criterion, evidence ?? JSON.stringify(rest)].filter(Boolean).join(": ")}\`;
${toDefaultBranch ? landingCode(releases) : ""}
// One step of the plan: a thread that starts from what the steps before it made, and commits on its own branch.
async function work({ needs, thread, wait }, { title, access, uses, task, decision }) {
  const commits = carried(needs);
  const said = Object.values(needs).flatMap(({ found }) => found ?? []);
  const decided = decision && (await wait("decide", decision)).outputs;
  const { thread_id, outputs, response } = await thread("work", {
    title,
    access,
    ...uses,
    prompt: [
      "You do one step of an approved plan, as one step of a flow. Other threads do the other steps, some of them at the same time. Do only yours.",
      ...(commits.length ? [\`\${access === "write" ? "First merge these commits into your branch" : "First check out these commits, merged"}. They are already in this clone, and your step builds on them:\\n\${listed(commits)}\`] : []),
      ...(said.length ? [\`What the steps before yours found:\\n\\n\${said.join("\\n\\n---\\n\\n")}\`] : []),
      ...(decided ? [\`The owner was asked: \${decision.ask}\\nThe answer: \${decided.choice}\${decided.note ? \`. \${decided.note}\` : ""}\`] : []),
      task,
      access === "write"
        ? "Commit your work on your branch. Do not push and do not open a pull request: the flow puts the steps together, checks the result and delivers it. What needs a release or production is checked after that."
        : "Commit nothing. Your answer is what the next steps get.",
      PLAN,
    ].join("\\n\\n"),
  });
  const own = madeBy({ thread_id, outputs });
  return { outputs: { thread_id, own: own.commit ?? null, branch: own.branch ?? null, commits: own.commit ? [own.commit] : commits, found: access === "read" && response ? [response] : [] } };
}

// What a thread pushed. One that found nothing to change has no commit, and the others go on.
function madeBy({ thread_id, outputs }) {
  const delivery = outputs.delivery ?? {};
  if (!["published", "unchanged"].includes(delivery.status) && delivery.message) throw new Error(\`Thread \${thread_id} pushed nothing: \${delivery.message}\`);
  return delivery.status === "published" ? delivery : {};
}

// The findings of each part: of the one that a finding names, or else of the one that changed the file it is about.
async function ownedBy(findings, needs, step) {
  const parts = Object.keys(PARTS);
  const read = findings.map((finding) => {
    try {
      const { evidence = finding, ...rest } = JSON.parse(finding);
      return { evidence, ...rest };
    } catch {
      return { evidence: finding };
    }
  });
  const named = ({ part }) => parts.find((number) => number === /\\d+/.exec(String(part ?? ""))?.[0]);
  let files = {};
  if (!read.every(named)) {
    files = (await step("owners", async ({ github }) => {
      const changed = await Promise.all(parts.map(async (number) => {
        const { own } = needs[\`stream-\${number}\`];
        return [number, own ? (await github.read(\`compare/\${now.base}...\${own}?per_page=1\`)).files.map(({ filename }) => filename) : []];
      }));
      return { outputs: { files: Object.fromEntries(changed) } };
    })).outputs.files;
  }
  // A tool can name a file from the folder it ran in, so the longest end of its path counts.
  const endIn = (text, file) => file.split("/").map((_, index, names) => names.slice(index).join("/")).find((end) => text.includes(end))?.length ?? 0;
  const owned = new Map();
  for (const finding of read) {
    const text = String(finding.evidence);
    const scores = parts.map((number) => Math.max(0, ...(files[number] ?? []).map((file) => endIn(text, file))));
    const best = Math.max(...scores);
    const owner = named(finding) ?? (best ? parts[scores.indexOf(best)] : parts.at(-1));
    owned.set(owner, [...(owned.get(owner) ?? []), finding]);
  }
  return owned;
}

// What a thread that checks something says, as a gate. Only a defect sends the work back. What it could not verify is asked
// of whoever started the run, and then only that is checked again, in the same thread.
async function judged(name, { thread, wait }, options, previous, first) {
  let prompt = first;
  let from = previous;
  for (let turn = 1; ; turn++) {
    const { thread_id, outputs, response } = await thread(turn === 1 ? name : \`\${name}-again-\${turn}\`, { ...(from ? { continue: from } : options), access: "read", prompt: prompt.join("\\n\\n") });
    from = thread_id;
    const all = [outputs.findings ?? []].flat().map((finding) => (typeof finding === "string" ? { evidence: finding } : finding));
    const found = all.length || outputs.verdict !== "defect" ? all : [{ evidence: response }];
    const findings = found.filter(({ blocks }) => blocks !== false);
    const later = found.filter(({ blocks }) => blocks === false);
    const open = [outputs.not_checked ?? []].flat().map((item) => (typeof item === "string" ? item : JSON.stringify(item)));
    if (findings.length) {
      return { outputs: { passed: false, findings, later, not_checked: open, feedback: findings.map(worded).join("\\n"), summary: \`\${findings.length} to fix: \${findings.map(({ criterion, evidence }) => criterion ?? evidence).join("; ")}\` } };
    }
    if (outputs.verdict === "pass" || outputs.verdict === "defect") return { outputs: { passed: true, later, not_checked: open } };
    if (outputs.verdict !== "could_not_verify") throw new Error(\`Thread \${thread_id} gave no verdict: \${response}\`);
    const missing = open.length ? open.map((item) => \`- \${item}\`).join("\\n") : response;
    const { outputs: answer } = await wait(\`missing-\${turn}\`, {
      ask: \`This could not be verified, and nothing that was found has to be fixed:\\n\\n\${missing}\\n\\ncheck-again checks only this again, once what it needs is there. send-back says with a note what has to be fixed, and in which step, such as step 2. accept-anyway goes on without it.\`,
      choices: ["check-again", "send-back", "accept-anyway"],
      note_for: ["send-back"],
    });
    if (answer.choice === "accept-anyway") return { outputs: { passed: true, later, not_checked: open } };
    if (answer.choice === "send-back") return { outputs: { passed: false, findings: [{ part: /\\bstep (\\d+)/i.exec(answer.note)?.[1], evidence: answer.note }], later, not_checked: open, feedback: answer.note } };
    prompt = [\`Check again only what you could not verify:\\n\${missing}\`, ...(answer.note ? [answer.note] : []), ANSWER];
  }
}

export default {
  title: ${quoted(spec.title)},
  description: ${quoted(`Does version ${version} of the approved plan: ${spec.goal.summary}`)},
  asked: () => ABOUT,
  inputs: {
    plan: { type: "json", description: "The plan this flow was made from", default: ${quoted({ thread_id: threadId, version })} },
    models: {
      type: "json",
      description: "The model, effort and fast mode of each step that has a thread. What one does not name comes from the run",
      ${modelsCode(modelsOf(work))},
    },
  },
  steps: [
${stepsCode(work, { ...plan, commands })}
  ],
  jobs: {
${work.map((stream) => streamCode(spec, stream)).join("\n")}
${fixing(joined(work))}
${integration(spec.title, toDefaultBranch)}
${reviewing(spec.title, commands)}
${toDefaultBranch ? landing(releases, commands) : proposal(spec.title)}
${verification(spec.title, toDefaultBranch, releases)}
${cleaning(toDefaultBranch)}
  },
};
`;
}

// The name it is stored under.
export const flowName = ({ title }: PlanSpec) =>
  `plan-${title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").slice(0, 60).replace(/-$/, "") || "flow"}`;
