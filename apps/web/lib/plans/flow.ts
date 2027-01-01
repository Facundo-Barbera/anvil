import type { Agent, WantedModel } from "@anvil/protocol";
import { TEST_SESSION } from "@/lib/access";
import { ORIGIN } from "@/lib/mcp/links";
import type { PlanSpec } from "./spec";
import { isSmall, namesStep, splitChecks, streamsOf, wavesOf, type Stream } from "./streams";

type FlowOfPlan = {
  agent: Agent;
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

// One without a model uses the one that was chosen for the work. Sonnet is a model of Claude, so another agent keeps its own.
function modelsOf(work: Stream[], agent: Agent): StepModels {
  const small: WantedModel = agent === "claude" ? { model: "sonnet" } : {};
  return {
    ...Object.fromEntries(work.map(({ number, simple, changes }) => [`${jobOf(number)}/work`, isSmall({ simple, changes }) ? small : {}])),
    ...(work.some(({ changes }) => changes !== null) ? { "integrate/merge": {} } : {}),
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

// Only this needs judgment: a merge, and what came back from the jobs after it. A later round goes on in the same thread.
const integration = (names: string[], title: string, toDefaultBranch: boolean) => `    integrate: {
      needs: ${quoted(names)},
      async run({ input, needs, thread, step, feedback, escalate }) {
        const commits = carried(needs);
        if (!commits.length) return { outputs: { commit: null, branches: [] } };
        const merged = await thread("merge", {
          title: ${quoted(`Put together: ${title}`)},
          access: "write",
          ...input.models["integrate/merge"],
          prompt: feedback
            ? [
                \`Your work came back:\\n\${feedback}\`,
                "Fetch the newest default branch and merge it into your branch. Then fix what came back, run the checks of the project, and commit it.",
                ...(escalate ? ["An earlier round came back with the same, so look for another cause and go another way."] : []),
                "Do not push and do not open a pull request. The flow does that.",
              ].join("\\n\\n")
            : [
                "You put together the work of the steps of a plan, as one step of a flow.",
                \`Your branch starts at the newest default branch. Merge these commits into it, one after the other. They are already in this clone. Keep what each side does, and commit the result:\\n\${listed(commits)}\`,
                "Then run the checks of the project, and fix only what the merge broke.",
                "Do not push and do not open a pull request. The flow does that.",
                PLAN,
              ].join("\\n\\n"),
        });
        if (!merged.outputs.delivery) {
          // It had nothing to merge if the default branch has all of it already.
          const there = await alreadyLanded({ step }, { commits });
          if (there) return { outputs: { commit: ${toDefaultBranch ? "there" : "null"}, branch: null, branches: Object.values(needs).flatMap((need) => need.branch ?? []) } };
        }
        const { branch, commit } = pushed(merged);
        return { outputs: { commit, branch, branches: [...Object.values(needs).flatMap((need) => need.branch ?? []), branch] } };
      },
    },`;

// From the integration to the default branch. The commit goes there without a pull request, so its CI is the one of that
// branch. If the branch moved, pushMain checks both together first.
const landing = (releases: string[]) => `    land: {
      needs: ["integrate"],
      permissions: { github: ["contents:write"] },
      run: ({ needs, step }) => (needs.integrate.commit ? pushMain({ step }, { commit: needs.integrate.commit }) : { outputs: { commit: null } }),
    },
    ci: {
      needs: ["land"],
      on_fail: { goto: "integrate" },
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
}
    clean: {
      needs: ["integrate", "ci"],
      permissions: { github: ["contents:write"] },
      run: ({ needs, step }) => (needs.integrate.commit ? discard({ step }, { branches: needs.integrate.branches }) : { outputs: {} }),
    },`;

// From the integration to a pull request, which is opened once CI passed.
const proposal = (title: string) => `    ci: {
      needs: ["integrate"],
      permissions: { github: ["contents:write", "pull_requests:write"] },
      on_fail: { goto: "integrate" },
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
      needs: ["integrate", "ci"],
      permissions: { github: ["pull_requests:write"] },
      async run({ needs, step }) {
        const { commit, branch } = needs.integrate;
        if (!commit) return { outputs: { commit } };
        const { outputs } = await openPr({ step }, { branch, title: ${quoted(title)}, body: ABOUT });
        return { outputs: { ...outputs, commit } };
      },
    },
    clean: {
      needs: ["integrate", "propose"],
      permissions: { github: ["contents:write"] },
      run({ needs, step }) {
        const { commit, branch, branches } = needs.integrate;
        return commit ? discard({ step }, { branches: branches.filter((other) => other !== branch) }) : { outputs: {} };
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
      async run({ input, needs, thread }) {
        const { commit, url } = needs.${toDefaultBranch ? "land" : last};
        const { outputs, response } = await thread("verify", {
          title: ${quoted(`Check: ${title}`)},
          access: "read",
          ...input.models["verify/verify"],
          prompt: [
            "You check the result of a plan, as the last step of a flow. Change nothing in the repository.",
            commit ? ${toDefaultBranch ? landed : "`Commit ${commit} is in the pull request ${url}, and its CI passed.`"} : "The steps changed nothing in the repository.",
            ${toDefaultBranch ? `"Then use the real product as a person does, where it runs in production, and check what follows. Reading the code is not enough."` : `"Then run the product from that commit, use it as a person does, and check what follows. Reading the code is not enough."`},
            CHECKS,
            ${quoted(READS_GITHUB)},
            'Call set_outputs with "verdict", "pass" or "fail", and with "not_checked", a list of what you could not check and why. If the verdict is "fail" only because you have no access that a check needs, also set "missing_access", a list of texts that say which access is missing and for what. Then write what you did and what you saw.',
            PLAN,
          ].join("\\n\\n"),
        });
        const missing = [outputs.missing_access ?? []].flat();
        if (outputs.verdict !== "pass" && missing.length) {
          throw new Error(\`The check could not finish, because it has no access to this:\\n\${missing.map((access) => \`- \${access}\`).join("\\n")}\\n\\nNothing has to be fixed. Once it has the access, relaunch verify/verify, which runs only this check again. What it said:\\n\${response}\`);
        }
        if (outputs.verdict !== "pass") throw new Error(\`The check did not pass: \${response}\`);
        return { outputs: { commit, url: url ?? null, not_checked: outputs.not_checked ?? [] } };
      },
    },`;
}

function stepsCode(work: Stream[], toDefaultBranch: boolean, releases: string[]) {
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
          entry({ "integrate/merge": "Put the steps together" }),
          entry({ "integrate/already-landed": "Look if it is there already" }, true),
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
          entry({ "clean/discard": "Delete the work branches" }),
        ]
      : []),
    entry({ "verify/verify": toDefaultBranch ? "Check it in production" : "Check the result" }),
  ].join("\n");
}

// What the jobs after the integration read on GitHub.
const landingCode = (releases: string[]) => `
const PASSED = ["success", "neutral", "skipped"];
// The jobs of the release. One of a matrix has its values after its name.
const RELEASE = ${quoted(releases)};
const isJob = (job, name) => \`\${name} \`.startsWith(\`\${job} \`);
const isRelease = (name) => RELEASE.some((job) => isJob(job, name));
const headOf = async (github, branch) => (await github.read(\`git/ref/heads/\${branch}\`)).object.sha;
`;

// The plan as the script of a recipe. From here on it is a recipe like every other one: it is stored with its versions,
// and whoever wants another flow edits it. The input plan says which plan it came from.
export function flowSource(plan: FlowOfPlan) {
  const { spec, threadId, version, toDefaultBranch, releases } = plan;
  const { work, checks } = splitChecks(streamsOf(spec));
  const checked = [
    `# What has to work\n\n${bullets([...work, ...checks].map(({ title, check }) => `${title}: ${check}`))}`,
    ...checks.flatMap(({ owner_decides: decision }) => (decision ? [`Leave this decision to the owner, and name it in your answer: ${decision.question}`] : [])),
  ].join("\n\n");
  return `import { ${["alreadyLanded", ...(toDefaultBranch ? [] : ["checkCommit"]), "discard", ...(toDefaultBranch ? [] : ["openPr"]), "pushed", ...(toDefaultBranch ? ["pushMain"] : [])].join(", ")} } from "anvil";

// Made from version ${version} of the plan of thread ${threadId}.

const ABOUT = ${written(`${spec.title}\n${spec.goal.summary}`)};

// What every step reads after its own part.
const PLAN = ${written(sharedOf(plan))};

// The part of the plan for each step.
const TASKS = {
${work.map((stream) => `  ${stream.number}: ${written(taskOf(spec, stream), "  ")},`).join("\n")}
};

const CHECKS = ${written(checked)};

// The work of the jobs before this one. One that made no commit passes on what it got.
const carried = (needs) => [...new Set(Object.values(needs).flatMap(({ commits }) => commits))];
const listed = (commits) => commits.map((commit) => \`- \${commit}\`).join("\\n");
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
  const delivery = outputs.delivery ?? {};
  // A step that found nothing to change has no commit, and the others go on.
  if (delivery.status !== "published" && delivery.message) throw new Error(\`Thread \${thread_id} pushed nothing: \${delivery.message}\`);
  const own = delivery.status === "published" ? delivery : {};
  return { outputs: { branch: own.branch ?? null, commits: own.commit ? [own.commit] : commits, found: access === "read" && response ? [response] : [] } };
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
      ${modelsCode(modelsOf(work, plan.agent))},
    },
  },
  steps: [
${stepsCode(work, toDefaultBranch, releases)}
  ],
  jobs: {
${work.map((stream) => streamCode(spec, stream)).join("\n")}
${integration(joined(work), spec.title, toDefaultBranch)}
${toDefaultBranch ? landing(releases) : proposal(spec.title)}
${verification(spec.title, toDefaultBranch, releases)}
  },
};
`;
}

// The name it is stored under.
export const flowName = ({ title }: PlanSpec) =>
  `plan-${title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").slice(0, 60).replace(/-$/, "") || "flow"}`;
