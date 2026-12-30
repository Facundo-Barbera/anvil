import { GetObjectCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import { machineTags, type EndedMachine, type LossEvidence, type MachineChange, type MachineFacts } from "@anvil/protocol";
import { endUnusedSessions } from "./desktop";
import { destroy, examine, forgetCleanup, list, listEnded, start, stop, tag, type Machine, type Tags } from "./fleet";
import { decide } from "./policy";
import { noRoomFor } from "./room";
import { tellWeb } from "./web";

const s3 = new S3Client();

const time = (value: string | null | undefined) => Date.parse(value ?? "") || 0;

async function savedTurn(threadId: string) {
  try {
    const { Body } = await s3.send(
      new GetObjectCommand({ Bucket: process.env.BUCKET, Key: `sessions/${threadId}/snapshot.json` }),
    );
    return (JSON.parse((await Body?.transformToString()) ?? "{}") as { turnId?: string }).turnId ?? null;
  } catch (error) {
    if (error instanceof NoSuchKey) return null;
    throw error;
  }
}

async function readFacts(machines: Machine[], ended: EndedMachine[], now: Date) {
  const observed = machines.map(({ id, thread_id, runs_on, state, started_at, reason, no_room }) => ({
    id,
    thread_id,
    runs_on,
    state,
    started_at,
    reason,
    no_room,
  }));
  const reply = await tellWeb({ kind: "review", observed_at: now.toISOString(), machines: observed, ended });
  return new Map((reply as { machines: MachineFacts[] }).machines.map((facts) => [facts.id, facts]));
}

async function refreshTags(machine: Machine, wanted: Tags) {
  const changed = Object.entries(wanted).filter(([key, value]) => (machine.tags[key] ?? "") !== value);
  if (changed.length) await tag(machine.id, Object.fromEntries(changed));
  Object.assign(machine.tags, wanted);
}

// Only the attempts of the current worker count, because it may save what an earlier one could not.
const attemptsOf = ({ tags }: Machine, facts: MachineFacts | undefined) =>
  tags[machineTags.saveRelease] === facts?.save_boot?.release.sha256 ? Number(tags[machineTags.saveAttempts] ?? 0) : 0;

async function review(machine: Machine, facts: MachineFacts | undefined, webAnswered: boolean, now: number) {
  const running = machine.state === "running";
  const { tags } = machine;

  if (!running && !tags[machineTags.stoppedAt]) {
    await refreshTags(machine, { [machineTags.stoppedAt]: new Date(now).toISOString() });
  }
  let saved = false;
  if (facts?.working && tags[machineTags.idleSince]) {
    await forgetCleanup(machine);
  } else if (facts && !facts.working) {
    const turn = facts.turn_id ?? "none";
    saved =
      facts.turn_id === null ||
      tags[machineTags.savedTurn] === turn ||
      (await savedTurn(machine.thread_id!)) === turn;
    await refreshTags(machine, {
      [machineTags.idleSince]: new Date(facts.idle_since).toISOString(),
      ...(saved ? { [machineTags.savedTurn]: turn } : {}),
    });
  }

  return decide(
    {
      running,
      working: facts ? facts.working : !webAnswered && !tags[machineTags.idleSince],
      saved,
      maySave: Boolean(facts?.save_boot),
      startedAt: time(machine.started_at),
      idleSince: time(tags[machineTags.idleSince]),
      seenAt: webAnswered ? time(facts?.seen_at) : now,
      stoppedAt: time(tags[machineTags.stoppedAt]),
      saveAttempts: attemptsOf(machine, facts),
    },
    now,
  );
}

// Says whether it was done. AWS may have no room to start a machine that has to save, and that is not a failed save.
async function apply(machine: Machine, action: MachineChange["action"], facts: MachineFacts | undefined) {
  if (action === "stop") await stop(machine.id);
  if (action === "destroy") await destroy(machine.id);
  if (action === "save") {
    const boot = facts!.save_boot!;
    const attempts = attemptsOf(machine, facts) + 1;
    await tag(machine.id, {
      [machineTags.saveAttempts]: String(attempts),
      [machineTags.saveRelease]: boot.release.sha256,
      [machineTags.stoppedAt]: "",
    });
    try {
      await start(machine.id, boot);
    } catch (error) {
      if (!noRoomFor(error)) throw error;
      await tag(machine.id, { [machineTags.saveAttempts]: String(attempts - 1) });
      return false;
    }
  }
  return true;
}

export async function clean() {
  const now = new Date();
  const problems: string[] = [];
  const report = (what: string) => (error: unknown) => {
    problems.push(`${what}: ${error instanceof Error ? error.message : "unknown"}`);
    return null;
  };

  const [machines, ended] = await Promise.all([list(), listEnded().catch(report("ended machines"))]);
  const facts = await readFacts(machines, ended ?? [], now).catch(report("review"));

  // Before anything below stops one of them.
  const losses: { id: string; evidence: LossEvidence }[] = await Promise.all(
    [...(facts?.values() ?? [])]
      .filter(({ lost }) => lost)
      .map(async ({ id }) => ({ id, evidence: await examine(id) })),
  );

  const isWatched = (id: string) => (facts ? Boolean(facts.get(id)?.watched) : true);
  await endUnusedSessions(isWatched, now.getTime()).catch(report("desktop sessions"));

  const changes: MachineChange[] = [];
  await Promise.all(
    machines
      .filter(({ state }) => state === "running" || state === "stopped")
      .map(async (machine) => {
        try {
          const known = facts?.get(machine.id);
          const action = await review(machine, known, facts !== null, now.getTime());
          if (action === "keep") return;
          const done = await apply(machine, action, known);
          if (done && machine.thread_id) changes.push({ id: machine.id, thread_id: machine.thread_id, action });
        } catch (error) {
          report(machine.id)(error);
        }
      }),
  );

  console.log(JSON.stringify({ machines: machines.length, changes, lost: losses.map(({ id }) => id) }));
  if (facts) await tellWeb({ kind: "report", changes, losses }).catch(report("report"));
  if (problems.length) throw new Error(problems.join("; "));
}
