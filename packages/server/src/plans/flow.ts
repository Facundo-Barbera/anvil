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
  // The workflows that release the default branch by themselves, and their jobs, as GitHub names them. Empty without a
  // release that is known.
  releases: Release[];
  // The workflows that only start once CI ended: those releases, and what follows one.
  afterCi: string[];
  // Whether the repository is the one of anvil, whose test people the last check can use.
  ofAnvil: boolean;
  // What checks a commit on a machine before it goes to the default branch. Null if the project names nothing that does.
  commands: string[] | null;
};
export type Release = { workflow: string; jobs: string[] };

const laterOf = ({ releases, afterCi }: Pick<FlowOfPlan, "releases" | "afterCi">) => afterCi.filter((name) => !releases.some(({ workflow }) => workflow === name));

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

// What blocks a review without a check of the plan that names it.
const DAMAGE = ["regression", "lost data", "security"];

// What a review looks at in every change, next to what the plan says of each step. It only blocks as one of DAMAGE.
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
  '- "verdict": "pass"; "defect" if a finding blocks; or "could_not_verify" if nothing blocks but you could not check something you have to, such as for a missing session, account or data. First try to make what is missing yourself.',
  '- "findings": a list with everything you found, empty if there is nothing. Each has "id", a short name that stays the same in later rounds; "part", the number of the step that made it; "blocks"; and "evidence", with the file and line or what you did and saw.',
  `- "blocks" names why the work cannot stay as it is: "check 2" if what check 2 of the plan asks for is not met, with its number, or one of ${DAMAGE.map(quoted).join(", ")}. A regression is something that worked before this work and no longer does. Everything else, also what always has to hold, has false and is kept for later.`,
  '- "missing": a list of what you could not check, each with why and what is missing for it.',
].join("\n");

// The sections of details for whoever does these steps. One that names a step by its number or its title is only for that
// step. The others are for all.
function detailsFor(spec: PlanSpec, streams: Stream[]) {
  const steps = spec.steps.map((step, index) => ({ number: index + 1, title: step.title }));
  return (spec.details ?? [])
    .filter(({ title }) => streams.some((stream) => namesStep(title, stream)) || !steps.some((step) => namesStep(title, step)))
    .map(({ title, text }) => `# ${title}\n\n${text}`);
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
    ...detailsFor(spec, [stream]),
  ].join("\n\n");

// What each thread of the flow works with, by the name of its step.
export type StepModels = Record<string, WantedModel>;

// One without a model uses the one that was chosen for the work.
function modelsOf(work: Stream[]): StepModels {
  const small: WantedModel = { model: "sonnet" };
  return {
    "ready/try": small,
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

// Before any step works: whether the checks at the end can be done at all. It makes what is missing, and only asks for what it
// cannot make. It is no gate, because there is no work yet that could go back.
function trying(spec: PlanSpec, work: Stream[], { toDefaultBranch, ofAnvil }: FlowOfPlan, commands: string[] | null, detailed: boolean) {
  const reviewed = changing(work).length > 0;
  const where = toDefaultBranch ? "where it runs in production" : reviewed ? "from the commit of the work" : "as it is";
  return `    ready: {
${ofAnvil ? '      session: "test",\n' : ""}      async run({ input, thread, wait }) {
        const answer = ${quoted(
          [
            "Call set_outputs with these, also if you did before:",
            '- "missing": a list with what a check cannot do without and you could not make, empty if there is nothing. Each is a text with the number of the check, what is missing, what you tried, and what a person has to do about it.',
            '- "ready": a text for whoever does the checks: what you tried that works and how, and what you made, with its address or id. Never a secret.',
          ].join("\n"),
        )};
        let tried = await thread("try", {
          title: ${quoted(`Try what the checks need: ${spec.title}`)},
          ...input.models["ready/try"],
          access: "read",
          prompt: [
            "You do the first step of a flow, before any step of an approved plan works. Try whether the checks at its end can be done, so that what they lack is known now and not after the work. Change nothing in the repository, do none of the work and do not judge the plan.",
            ${quoted(`${reviewed ? "A review reads the work and tries it on a machine with the repository. Then a last check uses" : "A last check uses"} the product ${where}, as a person does. Each has a new machine, so nothing stays of yours.${ofAnvil && reviewed ? " Only the last check can sign in as you can." : ""}`)},
            "For each check, find what it needs: a session or an account, test data, access to a service, tools and commands. Then try each of these in the way the check will use it: sign in, open the page, read the data, see that the command is there and starts. This is a short step, so run no whole build, test suite or check.",
            "Make what is missing yourself if you can, such as test data in a test account, and leave it where the checks find it. Never touch what belongs to real people.",
            "What a step of the plan makes, or what a release brings, cannot be there yet. It is not missing, and neither is what only makes a check easier.",
            CHECKS,
${detailed ? "            DETAILS,\n" : ""}            ${quoted(`# What each step changes\n\n${bullets(work.map(({ number, title, changes }) => `Step ${number}, ${title}: ${changes ?? "nothing, it only looks"}`))}`)},
${commands ? "            `The flow also runs these commands on the work, with its commit and branch filled in. Only look whether the scripts and tools in them are there:\\n${listed(COMMANDS)}`,\n" : ""}            ${quoted(READS_GITHUB)},
            answer,
            PLAN,
          ].join("\\n\\n"),
        });
        for (let turn = 1; ; turn++) {
          const { ready, missing: said = "The step ended without saying what is missing." } = tried.outputs;
          const missing = [said ?? []].flat().map((item) => (typeof item === "string" ? item : JSON.stringify(item))).filter(Boolean);
          now.ready = [ready].flat().filter(Boolean).map((item) => (typeof item === "string" ? item : JSON.stringify(item))).join("\\n");
          if (!missing.length) break;
          const lacks = \`The checks of this plan need something that is not there:\\n\\n\${listed(missing)}\`;
          const { outputs: reply } = await wait(\`missing-\${turn}\`, {
            ask: \`\${lacks}\\n\\nNo step works yet. try-again tries it once more, once it is there. start-anyway starts the work, and the checks are told what is missing. A note goes along with both, so never write a secret in it.\`,
            choices: ["try-again", "start-anyway", "abort"],
          });
          if (reply.choice === "abort") throw new Error(\`\${lacks}\\n\\nNo step worked.\`);
          const note = reply.note ? \`\\n\\nWhat was answered: \${reply.note}\` : "";
          if (reply.choice === "start-anyway") {
            now.ready += \`\\n\\nThis was missing, and the work started anyway:\\n\${listed(missing)}\${note}\`;
            break;
          }
          tried = await thread(\`try-\${turn + 1}\`, {
            continue: tried.thread_id,
            access: "read",
            prompt: [\`Try again only what was missing:\\n\${listed(missing)}\${note}\`, \`In "ready", repeat what you said before that still holds.\`, answer].join("\\n\\n"),
          });
        }
        return { outputs: { ready: now.ready, commits: [] } };
      },
    },`;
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
      needs: ${quoted(needs.length ? needs.map(jobOf) : ["ready"])},
      run: (context) => work(context, { ${options.join(", ")}, task: TASKS[${number}] }),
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
      async run({ needs, thread, step, round, feedback, findings, history, escalate }) {
        now.worked = round;
        const branches = Object.values(needs).flatMap((need) => need.branch ?? []);
        if (round === 1) return { outputs: { commits: carried(needs), branches, answers: [] } };
        if (!Object.keys(PARTS).length) throw new Error(\`The steps changed nothing, so nobody can fix what came back:\\n\${feedback}\`);
        // What somebody sent back although the check could not tell. The note can name its step, such as step 2.
        const notes = history
          .filter((said) => said.round === round - 1 && said.verdict === "could_not_verify" && !said.missing.length && said.feedback)
          .map(({ feedback: evidence }) => JSON.stringify({ part: /\\bstep (\\d+)/i.exec(evidence)?.[1], evidence }));
        const back = [...findings, ...notes];
        const owned = await ownedBy(back.length ? back : [feedback], needs, step);
        const fixes = await Promise.all([...owned].map(async ([number, own]) => {
          const fix = await thread(\`part-\${number}-fix\`, {
            continue: needs[\`stream-\${number}\`].thread_id,
            access: "write",
            prompt: [
              \`The work of all the steps was put together and checked, and this came back to your step:\\n\${own.map(worded).join("\\n")}\`,
              ...(now.commit ? [\`First bring everything into your branch: git fetch origin \${now.on} && git merge \${now.commit}. It has your work and that of the others.\`] : []),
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
      async run({ input, needs, thread, round, history, previousThreadId }) {
        const { commit, branch } = needs.integrate;
        if (!commit) return { outputs: { passed: true } };
        const before = now.reviewed;
        now.reviewed = commit;
        const others = history.filter((said) => said.round === round - 1 && said.job !== "review" && !said.passed).map(({ job, feedback }) => \`\${job}: \${feedback}\`);
        const prompt = !previousThreadId
          ? [
              "You review the work of all the steps of a plan together, before it goes anywhere, as one step of a flow. Change nothing in the repository.",
              \`It is commit \${commit}: git fetch origin \${branch} && git checkout --detach \${commit}. What changed: git diff \${now.base} \${commit}.\`,
              "Answer every criterion now and name everything you find at once, because the next round only looks at what is open and at what changed.",
              "The checks of the project run next to you, so do not repeat them. What needs a release or production is checked after it landed, so it is no finding and nothing that you could not verify. That the default branch moved is no finding either.",
              CHECKS,
              ...prepared(),
              ${quoted(`# What always has to hold\n\nLook at this too. What breaks it only blocks as one of these: ${DAMAGE.join(", ")}.\n\n${bullets(ALWAYS)}`)},
              ANSWER,
              PLAN,
            ]
          : now.worked !== round
            ? [SAME, "Name again every finding that is still open, also those that do not block.", ANSWER]
            : [
                \`What came back was worked on. The result is commit \${commit}: git fetch origin \${branch} && git checkout --detach \${commit}. What changed since your last look: git diff \${before} \${commit}.\`,
                ...(others.length ? [\`This came back from others, and was worked on too:\\n\${others.join("\\n\\n")}\`] : []),
                ...(needs.parts.answers.length ? [\`What the steps said:\\n\\n\${needs.parts.answers.join("\\n\\n---\\n\\n")}\`] : []),
                "Look only at your findings that are open and at what changed. A finding that was declined with a good reason is closed. Something else in the older code only counts if it blocks.",
                "Name again every finding that is still open, also those that do not block.",
                ANSWER,
              ];
        return judged("review", thread, { title: ${quoted(`Review: ${title}`)}, ...input.models["review/review"] }, previousThreadId, prompt);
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
function landing(plan: FlowOfPlan, commands: string[] | null) {
  const { releases, afterCi } = plan;
  const later = laterOf(plan);
  return `    land: {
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
        const look = async (name) => (await wait(name, { event: "github.checks", match: { sha: commit${afterCi.length ? ', without: AFTER_CI.join("\\n")' : ""} } })).outputs.checks;
        // The checks of a release that the push started are on the same commit, and the job after this one reads them.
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
      async run({ needs, ${later.length ? "step, " : ""}wait }) {
        const { commit } = needs.ci;
        if (!commit) return { outputs: { commit } };
${
  later.length
    ? `        // What follows the release only counts if the work changed a file with its name in the path.
        const { outputs: changed } = await step("changed", async ({ github }) => {
          const { files } = await github.read(\`compare/\${now.base}...\${now.reviewed}?per_page=1\`);
          return { outputs: { workflows: LATER.filter((workflow) => files.some(({ filename }) => wordsOf(filename).includes(wordsOf(workflow)))) } };
        });
`
    : ""
}        // The release of a newer commit counts too, and one that left the work to a newer one does not.
        const ended = await Promise.all(${later.length ? "[...RELEASES, ...changed.workflows]" : "RELEASES"}.map((workflow, index) => wait(\`wait-\${index + 1}\`, { event: "github.workflow_run", match: { workflow, sha: commit, contained: "true" } })));
        const failed = ended.filter(({ outputs }) => !outputs.passed);
        if (failed.length) throw new Error(\`The release did not pass for \${commit}:\\n\${failed.map(({ outputs }) => outputs.feedback ?? outputs.summary).join("\\n\\n")}\`);
        return { outputs: { commit } };
      },
    },`
    : ""
}`;
}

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

// How the last check reads GitHub. A relaunch also says it to one that was written before this was part of it.
export const READS_GITHUB =
  "Read GitHub Actions runs and their logs with gh, such as gh run list and gh run view --log. On the machine it goes through the git and gh proxy of anvil. Never look for, ask for or expect a GitHub token: no token is on the machine.";

// Whether the product does what the plan says needs judgment. What GitHub says about it is known by now. Only a defect goes
// back to the steps: what could not be checked is checked again here.
function verification(title: string, toDefaultBranch: boolean, releases: Release[], ofAnvil: boolean, detailed: boolean) {
  const last = !toDefaultBranch ? "propose" : releases.length ? "release" : "ci";
  const landed = releases.length
    ? "`Commit ${commit} is on the default branch. Its CI passed and its release ended.`"
    : "`Commit ${commit} is on the default branch, and its CI passed. If the project has a release, wait until the one that contains this commit ended. It has to be green.`";
  return `    verify: {
      needs: ${quoted(toDefaultBranch ? ["land", last] : [last])},
${ofAnvil ? '      session: "test",\n' : ""}      on_fail: { goto: "parts" },
      async run({ input, needs, thread, round, previousThreadId }) {
        const { commit, url } = needs.${toDefaultBranch ? "land" : last};
        const landed = commit ? ${toDefaultBranch ? landed : "`Commit ${commit} is in the pull request ${url}, and its CI passed.`"} : "The steps changed nothing in the repository.";
        const prompt = previousThreadId
          ? now.worked === round
            ? [\`What you found was fixed. \${landed}\`, "Check again only what was open and what the fix changed, in the same way as before.", ANSWER]
            : [SAME, ANSWER]
          : [
              "You check the result of a plan, as the last step of a flow. Change nothing in the repository.",
              landed,
              ${toDefaultBranch ? `"Then use the real product as a person does, where it runs in production, and check what follows. Reading the code is not enough."` : `"Then run the product from that commit, use it as a person does, and check what follows. Reading the code is not enough."`},
              CHECKS,
${detailed ? "              DETAILS,\n" : ""}              ...prepared(),
              "If everything passes, delete what was only made for the checks.",
              ${quoted(READS_GITHUB)},
              "Something is only a defect if it happens again when you repeat it, and while the product itself is healthy.",
              ANSWER,
              PLAN,
            ];
        const { outputs } = await judged("verify", thread, { title: ${quoted(`Check: ${title}`)}, ...input.models["verify/verify"] }, previousThreadId, prompt);
        return { outputs: { ...outputs, commit, url: url ?? null } };
      },
    },`;
}

function stepsCode(work: Stream[], plan: FlowOfPlan) {
  const { toDefaultBranch, releases, commands } = plan;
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
    entry({ "ready/try": "Try what the checks need" }),
    entry({ "ready/missing": "Ask for what the checks need" }, true),
    ...waves,
    ...(changes
      ? [
          entry({ "parts/owners": "Find whose work came back" }, true),
          entry(Object.fromEntries(changing(work).map(({ number, title }) => [`parts/part-${number}-fix`, `Fix: ${title}`])), true),
          entry({ "integrate/combine": "Put the steps together" }),
          entry({ "integrate/merge": "Solve the conflicts" }, true),
          entry({ "integrate/combine-solved": "Put the solved conflicts together" }, true),
          entry({ "review/review": "Review all of it", ...(toDefaultBranch && commands ? { "checks/run": "Run the checks" } : {}) }),
          ...(toDefaultBranch
            ? [
                entry({ "land/push-main": "Push to the default branch" }),
                entry({ "ci/checks": "Wait for CI" }),
                entry({ "ci/newer": "Look for a newer commit" }, true),
                entry({ "ci/checks-newer": "Wait for CI of a newer commit" }, true),
                ...(laterOf(plan).length ? [entry({ "release/changed": "Look what the release has to bring" })] : []),
                ...(releases.length ? [entry({ "release/wait": "Wait for the release" })] : []),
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
    ...(changes ? [entry({ "clean/discard": "Delete the work branches" })] : []),
  ].join("\n");
}

// What the jobs after the integration read on GitHub.
const landingCode = ({ releases, afterCi }: FlowOfPlan) => `
const PASSED = ["success", "neutral", "skipped"];
// The jobs of the release. One of a matrix has its values after its name.
const RELEASE = ${quoted(releases.flatMap(({ jobs }) => jobs))};
const RELEASES = ${quoted(releases.map(({ workflow }) => workflow))};
const isJob = (job, name) => \`\${name} \`.startsWith(\`\${job} \`);
const isRelease = (name) => RELEASE.some((job) => isJob(job, name));
${afterCi.length ? `// The workflows that only start once CI ended, so the wait for CI leaves them out.\nconst AFTER_CI = ${quoted(afterCi)};\n` : ""}${
  laterOf({ releases, afterCi }).length
    ? `// Those of them that follow the release. The flow only waits for one if the work is about it.
const LATER = AFTER_CI.filter((workflow) => !RELEASES.includes(workflow));
const wordsOf = (text) => \` \${text.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join(" ")} \`;
`
    : ""
}`;

// The plan as the script of a recipe. From here on it is a recipe like every other one: it is stored with its versions,
// and whoever wants another flow edits it. The input plan says which plan it came from.
export function flowSource(plan: FlowOfPlan) {
  const { spec, threadId, version, toDefaultBranch, releases, ofAnvil } = plan;
  const { work, checks } = splitChecks(streamsOf(spec));
  // A plan without changes has nothing that checks can be about, and CI checks what goes to a pull request.
  const commands = toDefaultBranch && changing(work).length ? plan.commands : null;
  const checked = [
    `# What has to work\n\nEach check has the number of its step.\n\n${bullets([...work, ...checks].map(({ number, title, check }) => `Check ${number}, ${title}: ${check}`))}`,
    ...checks.flatMap(({ owner_decides: decision }) => (decision ? [`Leave this decision to the owner, and name it in your answer: ${decision.question}`] : [])),
  ].join("\n\n");
  const details = checks.length ? detailsFor(spec, checks) : [];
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
${details.length ? `\n// What the plan says in full of the steps that are part of the last check.\nconst DETAILS = ${written(details.join("\n\n"))};\n` : ""}
// How every thread that checks something answers.
const ANSWER = ${written(ANSWER)};
// What a finding can name to send the work back: a check of the plan, or real damage.
const REASONS = ${quoted([...[...work, ...checks].map(({ number }) => `check ${number}`), ...DAMAGE])};
// What one is told that goes on only because it could not check something. The engine adds what that was.
const SAME = "Nothing changed since your last look.";
${commands ? `\n// The checks of the project, on a machine without an agent.\nconst COMMANDS = ${JSON.stringify(commands, null, 2)};\n` : ""}
// The steps that change something, by their number. What comes back goes to the thread of one of them.
const PARTS = ${quoted(Object.fromEntries(changing(work).map(({ number, title }) => [number, title])))};

// What is together so far: the commit, the branch that has it, the one it is merged on, where that started, and the commit
// that was reviewed last, the last round in which the steps worked, and what the checks can use. The script runs again from its first line every time, so this is always the same at the same place.
const now = { commit: null, on: null, work: null, base: null, reviewed: null, worked: null, branches: [], ready: "" };

// The work of the jobs before this one. One that made no commit passes on what it got.
const carried = (needs) => [...new Set(Object.values(needs).flatMap(({ commits }) => commits))];
const listed = (commits) => commits.map((commit) => \`- \${commit}\`).join("\\n");
const headOf = async (github, branch) => (await github.read(\`git/ref/heads/\${branch}\`)).object.sha;
const prepared = () => (now.ready ? [\`# What was tried for the checks before the work started\\n\\n\${now.ready}\`] : []);
const worded = ({ id, blocks, evidence, ...rest }) => \`- \${[id, blocks, evidence ?? JSON.stringify(rest)].filter(Boolean).join(": ")}\`;
${toDefaultBranch ? landingCode(plan) : ""}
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

// What a thread that checks something says, as a gate. Only a finding that names one of REASONS sends the work back. One that
// blocks without a reason, and what could not be verified, keep the work where it is, and the engine lets it check that again.
async function judged(name, thread, options, previous, prompt) {
  const { outputs, response } = await thread(name, { ...(previous ? { continue: previous } : options), access: "read", prompt: prompt.join("\\n\\n") });
  const found = [outputs.findings ?? []].flat().map((finding) => {
    const { blocks, ...rest } = typeof finding === "string" ? { evidence: finding } : finding;
    const said = String(blocks).toLowerCase();
    return { ...rest, blocks: blocks === false ? false : (REASONS.find((reason) => reason === said || reason === \`check \${said}\`) ?? null) };
  });
  const findings = found.filter(({ blocks }) => blocks);
  const kept = { later: found.filter(({ blocks }) => !blocks), missing: [outputs.missing ?? []].flat() };
  if (findings.length) {
    return { outputs: { ...kept, verdict: "defect", passed: false, findings, feedback: findings.map(worded).join("\\n"), summary: \`\${findings.length} to fix: \${findings.map(({ id, blocks, evidence }) => \`\${blocks}: \${id ?? evidence}\`).join("; ")}\` } };
  }
  const unnamed = found.filter(({ blocks }) => blocks === null).map(({ id, evidence }) => \`Why \${id ?? evidence} blocks: one of \${REASONS.join(", ")}, or false.\`);
  if (!found.length && outputs.verdict === "defect") unnamed.push("What the defect is: no finding says it.");
  if (!unnamed.length && (outputs.verdict === "pass" || outputs.verdict === "defect")) return { outputs: { ...kept, verdict: "pass", passed: true } };
  const silent = ["pass", "defect", "could_not_verify"].includes(outputs.verdict) ? [] : ["The check ended without a verdict."];
  return { outputs: { ...kept, missing: [...kept.missing, ...unnamed, ...silent], verdict: "could_not_verify", passed: false, feedback: response } };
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
${trying(spec, work, plan, commands, details.length > 0)}
${work.map((stream) => streamCode(spec, stream)).join("\n")}
${fixing(joined(work))}
${integration(spec.title, toDefaultBranch)}
${reviewing(spec.title, commands)}
${toDefaultBranch ? landing(plan, commands) : proposal(spec.title)}
${verification(spec.title, toDefaultBranch, releases, ofAnvil, details.length > 0)}
${cleaning(toDefaultBranch)}
  },
};
`;
}

// The name it is stored under.
export const flowName = ({ title }: PlanSpec) =>
  `plan-${title.normalize("NFKD").toLowerCase().replace(/[^a-z0-9\s-]/g, "").trim().replace(/[\s-]+/g, "-").slice(0, 60).replace(/-$/, "") || "flow"}`;
