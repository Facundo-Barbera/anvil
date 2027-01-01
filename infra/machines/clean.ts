import { GetObjectCommand, NoSuchKey, S3Client } from "@aws-sdk/client-s3";
import {
  machineTags,
  type Direct,
  type EndedMachine,
  type LossEvidence,
  type MachineChange,
  type MachineFacts,
  type ReviewReply,
  type Tick,
} from "@anvil/protocol";
import { endUnusedSessions } from "./desktop";
import { tendEnvironments } from "./environments";
import { destroy, examine, forgetCleanup, list, listEnded, stage, start, stop, tag, type Machine, type Tags } from "./fleet";
import { asksToSave, decide } from "./policy";
import { noRoomFor } from "./room";
import { tendServers } from "./servers";
import { askWatch, tellBackend, wakeFlows } from "./backend";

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

// Kept while this function stays warm. A new one gets another from the backend.
let direct: Direct | undefined;

// What the last save of the machine itself says counts for more than the save that is in S3, which can be from before it.
const isSaved = (tags: Tags, { turn_id, save_failed }: MachineFacts) => !save_failed && (turn_id === null || tags[machineTags.savedTurn] === turn_id);

// A machine whose work may still have to be saved, which only the backend can start.
const needsBackend = ({ state, tags }: Machine, facts: MachineFacts | undefined, now: number) =>
  state === "stopped" &&
  Boolean(facts?.may_save && !isSaved(tags, facts)) &&
  asksToSave({ stoppedAt: time(tags[machineTags.stoppedAt]), saveAttempts: Number(tags[machineTags.saveAttempts] ?? 0) }, now);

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
  const review: Extract<Tick, { kind: "review" }> = { kind: "review", observed_at: now.toISOString(), machines: observed, ended };
  const byId = (facts: MachineFacts[]) => new Map(facts.map((machine) => [machine.id, machine]));
  const watched = direct ? await askWatch(direct, review) : null;
  if (watched) {
    const facts = byId(watched.machines);
    if (!machines.some((machine) => needsBackend(machine, facts.get(machine.id), now.getTime()))) return { facts, due: watched.due };
  }
  const reply = (await tellBackend({ ...review, direct: !watched })) as ReviewReply;
  if (!watched) direct = reply.direct;
  return { facts: byId(reply.machines), due: true };
}

async function refreshTags(machine: Machine, wanted: Tags) {
  const changed = Object.entries(wanted).filter(([key, value]) => (machine.tags[key] ?? "") !== value);
  if (changed.length) await tag(machine.id, Object.fromEntries(changed));
  Object.assign(machine.tags, wanted);
}

// Only the attempts of the current worker count, because it may save what an earlier one could not.
const attemptsOf = ({ tags }: Machine, facts: MachineFacts | undefined) =>
  tags[machineTags.saveRelease] === facts?.save_boot?.release.sha256 ? Number(tags[machineTags.saveAttempts] ?? 0) : 0;

async function review(machine: Machine, facts: MachineFacts | undefined, answered: boolean, now: number) {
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
    saved = isSaved(tags, facts) || (!facts.save_failed && (await savedTurn(machine.thread_id!)) === turn);
    await refreshTags(machine, {
      [machineTags.idleSince]: new Date(facts.idle_since).toISOString(),
      ...(saved ? { [machineTags.savedTurn]: turn } : {}),
    });
  }

  return decide(
    {
      running,
      working: facts ? facts.working : !answered && !tags[machineTags.idleSince],
      saved,
      finished: Boolean(facts?.finished),
      maySave: Boolean(facts?.save_boot),
      startedAt: time(machine.started_at),
      idleSince: time(tags[machineTags.idleSince]),
      seenAt: answered ? time(facts?.seen_at) : now,
      stoppedAt: time(tags[machineTags.stoppedAt]),
      saveAttempts: attemptsOf(machine, facts),
    },
    now,
  );
}

// Says whether it was done. AWS may have no room to start a machine that has to save, and that is not a failed save.
async function apply(machine: Machine, action: MachineChange["action"], facts: MachineFacts | undefined) {
  if (action === "stop") await stop(machine);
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

// A line that CloudWatch makes metrics of. They are by type only, and the line also says which machine it was.
function measure({ id, runs_on }: Machine, { vitals, is_check }: MachineFacts) {
  if (!vitals) return;
  const used = ({ totalMb, freeMb }: { totalMb: number; freeMb: number }) => totalMb - freeMb;
  const Metrics = ["MemoryUsed", "DiskUsed"].map((Name) => ({ Name, Unit: "Megabytes" }));
  const line = {
    _aws: { Timestamp: Date.now(), CloudWatchMetrics: [{ Namespace: "anvil/machines", Dimensions: [["RunsOn"]], Metrics }] },
    RunsOn: runs_on,
    machine: id,
    check: is_check,
    MemoryUsed: used(vitals.memory),
    DiskUsed: used(vitals.disk),
  };
  // Without what Lambda puts before the lines of console.log.
  process.stdout.write(`${JSON.stringify(line)}\n`);
}

export async function clean() {
  const now = new Date();
  const problems: string[] = [];
  const report = (what: string) => (error: unknown) => {
    problems.push(`${what}: ${error instanceof Error ? error.message : "unknown"}`);
    return null;
  };

  const [machines, ended] = await Promise.all([list(), listEnded().catch(report("ended machines"))]);
  const reviewed = await readFacts(machines, ended ?? [], now).catch(report("review"));
  const facts = reviewed?.facts;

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
          if (known && machine.state === "running") measure(machine, known);
          const action = await review(machine, known, facts !== undefined, now.getTime());
          if (action === "keep") return;
          const done = await apply(machine, action, known);
          if (done && machine.thread_id) changes.push({ id: machine.id, thread_id: machine.thread_id, action });
        } catch (error) {
          report(machine.id)(error);
        }
      }),
  );

  console.log(JSON.stringify({ machines: machines.length, changes, lost: losses.map(({ id }) => id) }));
  // Without anything to do or to tell, the backend is left alone.
  const { due = false } = reviewed ?? {};
  if (due || (facts && changes.length + losses.length)) {
    await tellBackend({ kind: "report", changes, losses }).catch(report("report"));
    await wakeFlows().catch(report("flows"));
  }
  // The images and the dev servers are those of production.
  if (!stage) problems.push(...(await Promise.all([tendEnvironments(now.getTime()), tendServers(now.getTime())])).flat());
  if (problems.length) throw new Error(problems.join("; "));
}
