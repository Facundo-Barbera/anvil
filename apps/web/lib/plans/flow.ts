import type { WantedModel } from "@anvil/protocol";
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

// One without a model uses the one that was chosen for the work.
function modelsOf(work: Stream[]): StepModels {
  const small: WantedModel = { model: "sonnet" };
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

// What both ways to deliver share: put together, check, and start again from the newest default branch if that is needed.
const integration = (names: string[], title: string, toDefaultBranch: boolean) => `    integrate: {
      needs: ${quoted(names)},
      permissions: { github: ["contents:write", "pull_requests:write"] },
      async run({ input, needs, thread, step, wait }) {
        const branches = Object.values(needs).flatMap(({ branch }) => branch ?? []);
        let commits = carried(needs);
        if (!commits.length) return { outputs: { commit: null } };
        // Why the last round did not get through, and what its thread has to do about it.
        let problem = "";
        let task = "Then run the checks of the project, and fix only what the merge broke.";
        for (let round = 1; ; round++) {
          const merged = pushed(
            await thread(\`merge-\${round}\`, {
              title: ${quoted(`Put together: ${title}`)},
              access: "write",
              ...input.models["integrate/merge"],
              prompt: [
                "You put together the work of the steps of a plan, as one step of a flow.",
                \`Your branch starts at the newest default branch. Merge these commits into it, one after the other. They are already in this clone. Keep what each side does, and commit the result:\\n\${listed(commits)}\`,
                task,
                "Do not push and do not open a pull request. The flow does that.",
                PLAN,
              ].join("\\n\\n"),
            }),
          );
          branches.push(merged.branch);
          if (problem && merged.commit === commits[0]) throw new Error(\`This stopped the flow, and another round changed nothing:\\n\${problem}\`);
          commits = [merged.commit];
          const inRound = { step: (name, code) => step(\`\${name}-\${round}\`, code), wait: (name, options) => wait(\`\${name}-\${round}\`, options) };
          try {
            await checkCommit(inRound, { commit: merged.commit });
          } catch (error) {
            if (!String(error.message).startsWith("CI did not pass")) throw error;
            problem = error.message;
            task = \`Then fix this, and commit it:\\n\${problem}\`;
            continue;
          }
${
  toDefaultBranch
    ? `          // pushMain, for a branch that others move too: if it moved, the next round starts from where it is.
          const { outputs } = await step(\`push-main-\${round}\`, async ({ github }) => {
            const branch = await github.defaultBranch();
            const { refused } = await github.change({ kind: "forward-branch", branch, commit: merged.commit });
            return { outputs: { branch, commit: merged.commit, refused } };
          });
          if (outputs.refused) {
            problem = \`\${outputs.branch} did not take the commit: \${outputs.refused}\`;
            task = "Then run the checks of the project, and fix only what the merge broke.";
            continue;
          }
          await discard({ step }, { branches });
          return { outputs: { commit: merged.commit, branch: outputs.branch } };`
    : `          const { outputs } = await openPr({ step }, { branch: merged.branch, title: ${quoted(title)}, body: ABOUT });
          await discard({ step }, { branches: branches.filter((branch) => branch !== merged.branch) });
          return { outputs: { ...outputs, commit: merged.commit } };`
}
        }
      },
    },`;

const verification = (title: string, toDefaultBranch: boolean) => `    verify: {
      needs: ["integrate"],
      async run({ input, needs, thread }) {
        const { commit, url } = needs.integrate;
        const { outputs, response } = await thread("verify", {
          title: ${quoted(`Check: ${title}`)},
          access: "read",
          ...input.models["verify/verify"],
          prompt: [
            "You check the result of a plan, as the last step of a flow. Change nothing in the repository.",
            commit ? ${
              toDefaultBranch
                ? `\`Commit \${commit} is on the default branch. Wait until its CI ended, and the release after it if the project has one. A newer commit that contains it counts too. Both have to be green.\``
                : `\`Commit \${commit} is in the pull request \${url}. Its CI has to be green.\``
            } : "The steps changed nothing in the repository.",
            ${toDefaultBranch ? `"Then use the real product as a person does, where it runs in production, and check what follows. Reading the code is not enough."` : `"Then run the product from that commit, use it as a person does, and check what follows. Reading the code is not enough."`},
            CHECKS,
            "Read GitHub Actions runs and their logs with gh, such as gh run list and gh run view --log. On the machine it goes through the git and gh proxy of anvil. Never look for, ask for or expect a GitHub token: no token is on the machine.",
            'Call set_outputs with "verdict", "pass" or "fail", with "runs", the address and conclusion of each CI and release run, and with "not_checked", a list of what you could not check and why. Then write what you did and what you saw.',
            PLAN,
          ].join("\\n\\n"),
        });
        if (outputs.verdict !== "pass") throw new Error(\`The check did not pass: \${response}\`);
        return { outputs: { commit, url: url ?? null, runs: outputs.runs ?? null, not_checked: outputs.not_checked ?? [] } };
      },
    },`;

function stepsCode(work: Stream[], toDefaultBranch: boolean) {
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
          entry({ "integrate/stage-commit": "Send it to the checks" }),
          entry({ "integrate/ci": "Checks on GitHub" }),
          entry({ "integrate/unstage-commit": "Clean up the checks" }),
          entry(toDefaultBranch ? { "integrate/push-main": "Push to the default branch" } : { "integrate/open-pr": "Open the pull request" }),
          entry({ "integrate/discard": "Delete the work branches" }),
        ]
      : []),
    entry({ "verify/verify": toDefaultBranch ? "Check it in production" : "Check the result" }),
  ].join("\n");
}

// The plan as the script of a recipe. From here on it is a recipe like every other one: it is stored with its versions,
// and whoever wants another flow edits it. The input plan says which plan it came from.
export function flowSource(plan: FlowOfPlan) {
  const { spec, threadId, version, toDefaultBranch } = plan;
  const { work, checks } = splitChecks(streamsOf(spec));
  const checked = [
    `# What has to work\n\n${bullets([...work, ...checks].map(({ title, check }) => `${title}: ${check}`))}`,
    ...checks.flatMap(({ owner_decides: decision }) => (decision ? [`Leave this decision to the owner, and name it in your answer: ${decision.question}`] : [])),
  ].join("\n\n");
  return `import { ${["checkCommit", "discard", ...(toDefaultBranch ? [] : ["openPr"]), "pushed"].join(", ")} } from "anvil";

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
      ${modelsCode(modelsOf(work))},
    },
  },
  steps: [
${stepsCode(work, toDefaultBranch)}
  ],
  jobs: {
${work.map((stream) => streamCode(spec, stream)).join("\n")}
${integration(joined(work), spec.title, toDefaultBranch)}
${verification(spec.title, toDefaultBranch)}
  },
};
`;
}

// The name it is stored under.
export const flowName = ({ title }: PlanSpec) =>
  `plan-${title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").slice(0, 60).replace(/-$/, "") || "flow"}`;
