import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { gitEnvironment } from "@anvil/git";

const run = promisify(execFile);

const REASON_LIMIT = 500;
// What git says when GitHub did not decide about what was asked.
const NO_DECISION = /returned error: (408|429|5\d\d)|HTTP (408|429|5\d\d)|Could not resolve host|Failed to connect|Connection (timed out|reset|refused)|Operation timed out|Empty reply from server|Internal Server Error/i;
// A connection that did not work or ended early, in the words of git, whatever curl adds. Git says it also after a refusal,
// and then the refusal is the reason.
const NO_CONNECTION = /unable to access 'https?:|the remote end hung up unexpectedly|unexpected disconnect|early EOF|RPC failed/i;
// The last ones are about the certificate or the address, which are the same the next time.
const REFUSED = /returned error: [34]\d\d|HTTP [34]\d\d|rejected|declined|denied|exceeds|not our ref|certificate|CA cert|illegal format|Protocol .* (not supported|disabled)/i;
// It can have any word in it.
const ADDRESS = /'https?:[^']*'/g;

// Why a command failed, and whether the same one can work later.
export function gitFailure({ stderr = "" }: { stderr?: string }) {
  const lines = stderr.split("\n").filter((line) => !/^(To |hint:|error: failed to push)/.test(line));
  const reason = lines.join(" ").replace(/(\s|remote:)+/g, " ").trim();
  const passes = NO_DECISION.test(reason) || (NO_CONNECTION.test(reason) && !REFUSED.test(reason.replace(ADDRESS, "")));
  return { reason: reason.slice(0, REASON_LIMIT) || "git gave no reason", passes };
}

export async function git(cwd: string, args: string[], token?: string) {
  const { stdout } = await run("git", args, {
    cwd,
    maxBuffer: Infinity,
    env: {
      NODE_ENV: process.env.NODE_ENV,
      PATH: process.env.PATH,
      HOME: cwd,
      ...gitEnvironment(token),
    },
  });
  return stdout.trim();
}
