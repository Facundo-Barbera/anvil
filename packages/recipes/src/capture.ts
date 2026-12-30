import type { Actions } from "./tools.js";
import { CAPTURE_SCRIPT } from "./capture-script.js";

const PLAYWRIGHT = "1.66.1";
const FOLDER = "visual-evidence";
const TOOLS = ".anvil-capture";

type Capture = {
  name: string;
  before: string;
  after: string;
  routes: string[];
  setup: string;
  start: string;
  url: string;
  sizes: { name: string; width: number; height: number }[];
  highlights: boolean;
};

// The browser comes from an image that the recipe picks, so the machine only needs Docker.
export function captureChange({ step }: Pick<Actions, "step">, { name, ...options }: Capture) {
  const encoded = (text: string) => Buffer.from(text).toString("base64");
  return step(name, {
    runsOn: "ec2-large",
    setup: ["docker"],
    artifacts: [`${FOLDER}/`],
    commands: [
      `for commit in ${options.before} ${options.after}; do git cat-file -e "$commit^{commit}" 2> /dev/null || git fetch --quiet origin "$commit" || exit 1; done`,
      `mkdir -p ${FOLDER} ${TOOLS} && echo ${encoded(CAPTURE_SCRIPT)} | base64 -d > ${TOOLS}/capture.mjs && echo ${encoded(JSON.stringify(options))} | base64 -d > ${TOOLS}/options.json`,
      `docker run --rm --init --shm-size=1g -v "$PWD:/repository" -e CI=1 mcr.microsoft.com/playwright:v${PLAYWRIGHT}-noble bash -c 'set -e; git config --global --add safe.directory "*"; mkdir /capture; cd /capture; cp /repository/${TOOLS}/* .; npm init -y > /dev/null; npm install --no-audit --no-fund playwright@${PLAYWRIGHT} > /dev/null; node capture.mjs /repository /repository/${FOLDER}'`,
    ],
  });
}
