import { spawn } from "node:child_process";
import { once } from "node:events";
import { Readable, Writable } from "node:stream";
import { setTimeout as after } from "node:timers/promises";
import { client, methods, ndJsonStream, PROTOCOL_VERSION, RequestError, type ContentBlock, type McpServer, type NewSessionResponse, type PromptResponse, type SessionConfigOption } from "@agentclientprotocol/sdk";
import type { AgentModel, FinishReport, TurnMessage } from "@anvil/protocol";
import type { AgentUser } from "./environment.js";
import { FIRST_TO_END, OWN_PROCESSES } from "./isolated.js";
import { TOOL_SERVER } from "./managed-settings.js";
import type { ModelCallLog } from "./model-calls.js";
import { openCodeEvents } from "./opencode-events.js";
import { installOpenCode, OPENCODE, openCodeEnvironment, prepareOpenCode } from "./opencode-home.js";
import { serveKey } from "./opencode-relay.js";
import { NOTHING_LEFT, type AgentRuntime, type Work, type Worked } from "./runtime.js";
import type { ThreadSession } from "./session.js";

type OpenCodeOptions = {
  user: AgentUser;
  // Without one there are only the free models.
  key: string | null;
  // By its own id, or null to go on with what the session has.
  model: string | null;
  desktop: boolean;
  // As in owner/name.
  repository: string | null;
  // The shell reads this file before every command.
  secretsFile: string | null;
  session: ThreadSession;
  calls: ModelCallLog;
  // What the person can choose from.
  offers(models: AgentModel[]): void;
};

const CANCEL_LIMIT = 5_000;
const EXIT_LIMIT = 1_000;
const SAID = 2_000;
// Not part of ACP yet. OpenCode puts the message into the work that is going on.
const STEER = "_session/steering";
const NO_KEY = -32000;
const WRONG_PARAMS = -32602;
const LIMIT = /usage limit|rate.?limit|quota|too many requests|insufficient (balance|credit|funds)|\b429\b/i;

const failed = (message: string, code: "agent_error" | "rate_limited" | "session_failed" = "agent_error"): FinishReport => ({
  outcome: "failed",
  failure: { code, message },
});

const ENDINGS: Record<string, string> = {
  max_tokens: "The answer of the model got too long and was cut",
  max_turn_requests: "OpenCode reached its own limit of steps",
  refusal: "The model refused to go on",
  cancelled: "OpenCode stopped the work by itself",
};

function wordsOf(error: unknown) {
  if (!(error instanceof Error)) return "unknown";
  const data = error instanceof RequestError ? error.data : undefined;
  const detail = typeof data === "string" ? data : data && typeof data === "object" && "message" in data ? String(data.message) : "";
  return detail && !error.message.includes(detail) ? `${error.message}: ${detail}` : error.message;
}

const modelOption = (options: SessionConfigOption[] | null | undefined) =>
  options?.find((option): option is Extract<SessionConfigOption, { type: "select" }> => option.type === "select" && (option.category === "model" || option.id === "model"));

const modelsOf = (options: SessionConfigOption[] | null | undefined): AgentModel[] =>
  (modelOption(options)?.options ?? []).flatMap((item) => ("options" in item ? item.options : [item])).map(({ value, name }) => ({ id: value, name }));

// What a prompt used. OpenCode says it in its answer, and the types of ACP do not have it there yet.
type TokenCounts = Partial<Record<"inputTokens" | "outputTokens" | "thoughtTokens" | "cachedReadTokens" | "cachedWriteTokens", number | null>>;

class UnknownModel extends Error {}

// OpenCode, as an agent that speaks the Agent Client Protocol over its input and output. Its conversation is a database in
// the home of the agent, which the session saves and brings back.
export function openCodeRuntime({ user, key, model, desktop, repository, secretsFile, session, calls, offers }: OpenCodeOptions): AgentRuntime {
  let wanted = model;
  let offered = false;

  function failureOf(error: unknown): FinishReport {
    const words = wordsOf(error);
    if (error instanceof UnknownModel) return failed(error.message);
    if (LIMIT.test(words)) return failed(words, "rate_limited");
    if (error instanceof RequestError && error.code === NO_KEY) {
      const why = key ? "OpenCode did not accept the key of the account" : "This model needs an OpenCode account with a key, and the thread has none";
      return failed(`${why} (${words})`, "session_failed");
    }
    return failed(`OpenCode failed: ${words}`);
  }

  return {
    holds: async (ids) => ids.filter((id) => session.state.read?.includes(id)),
    work,
  };

  // What was asked is kept until the conversation has it, because the next turn gets only what is new.
  async function work(turn: Work): Promise<Worked> {
    const prompt = [session.state.unsent, turn.prompt].filter(Boolean).join("\n\n");
    let started = false;
    const start = async () => {
      started = true;
      await session.remember({ unsent: undefined });
    };
    try {
      const report = await converse({ ...turn, prompt }, start);
      // Without a report this turn asks again by itself.
      if (report && !started && prompt) await session.remember({ unsent: prompt });
      return { report, started };
    } catch (error) {
      if (!started && prompt) await session.remember({ unsent: prompt });
      throw error;
    }
  }

  // Null when the owner took the machine. `start` is called once OpenCode was given the prompt.
  async function converse({ prompt, instructions, planning, tools, inbox, checkInbox, taken, signal, observe }: Work, start: () => Promise<void>): Promise<FinishReport | null> {
    await installOpenCode(signal);
    await prepareOpenCode(user, instructions);
    signal.throwIfAborted();

    const relay = key ? await serveKey(key) : null;
    const events = openCodeEvents(observe);
    const child = spawn("choom", [...FIRST_TO_END, ...OWN_PROCESSES, OPENCODE, "acp"], {
      cwd: user.workspace,
      env: openCodeEnvironment({ user, relay, desktop, repository, secretsFile, planning }) as NodeJS.ProcessEnv,
      uid: user.uid,
      gid: user.gid,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let said = "";
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => {
      said = (said + chunk).slice(-SAID);
    });
    const exited = new Promise<string>((resolve) => {
      child.once("error", (error) => resolve(error.message));
      child.once("exit", (code, by) => resolve(`OpenCode ended by itself (${by ?? `code ${code}`})${said.trim() ? `: ${said.trim()}` : ""}`));
    });
    child.stdin.on("error", () => {});

    const { agent } = client({ name: "anvil" })
      // Nobody is there to be asked.
      .onRequest(methods.client.session.requestPermission, ({ params }) => {
        const yes = params.options.find(({ kind }) => kind === "allow_once") ?? params.options.find(({ kind }) => kind === "allow_always");
        return { outcome: yes ? { outcome: "selected", optionId: yes.optionId } : { outcome: "cancelled" } };
      })
      .onNotification(methods.client.session.update, ({ params }) => {
        if (params.sessionId !== sessionId) return;
        if (/^(agent_|tool_)/.test(params.update.sessionUpdate)) working = true;
        events.update(params.update);
      })
      .connect(ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout) as ReadableStream<Uint8Array>));
    // A request to a process that is gone would wait forever.
    const answered = <Answer>(request: Promise<Answer>): Promise<Answer> =>
      Promise.race([
        request.catch(async (error: unknown) => {
          // Its pipes close right before it is gone, and only then there is a reason.
          const why = error instanceof RequestError ? null : await Promise.race([exited, after(EXIT_LIMIT, null)]);
          throw why ? new Error(why) : error;
        }),
        exited.then((why) => Promise.reject<Answer>(new Error(why))),
      ]);

    let { sessionId } = session.state;
    let using: string | null = null;
    // What this process was told. What a session says that it uses does not count: after another key it can be wrong.
    let chosen: string | null = null;
    let free: string | null = null;
    let prompting = false;
    // OpenCode did something with the prompt, so its conversation has it.
    let working = false;
    let killer: NodeJS.Timeout | undefined;
    const cancel = () => {
      if (!prompting || !sessionId) return void child.kill("SIGKILL");
      killer ??= setTimeout(() => child.kill("SIGKILL"), CANCEL_LIMIT);
      agent.notify(methods.agent.session.cancel, { sessionId }).catch(() => child.kill("SIGKILL"));
    };

    function know(options: SessionConfigOption[] | null | undefined) {
      using = modelOption(options)?.currentValue ?? using;
      const models = modelsOf(options);
      free = models.find(({ id }) => id === using)?.id ?? models[0]?.id ?? null;
      if (!offered && models.length) offers(models);
      offered ||= models.length > 0;
    }

    async function openSession() {
      await answered(agent.request(methods.agent.initialize, { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {}, clientInfo: { name: "anvil", version: "1" } }));
      const mcpServers: McpServer[] = [
        { type: "http", name: TOOL_SERVER, url: tools.url, headers: [{ name: "Authorization", value: `Bearer ${tools.token}` }] },
      ];
      const given = { cwd: user.workspace, mcpServers };
      if (sessionId) return know((await answered(agent.request(methods.agent.session.resume, { sessionId, ...given }))).configOptions);
      const opened: NewSessionResponse = await answered(agent.request(methods.agent.session.new, given));
      sessionId = opened.sessionId;
      await session.remember({ sessionId });
      know(opened.configOptions);
    }

    async function choose(id: string) {
      if (id === chosen) return;
      try {
        know((await answered(agent.request(methods.agent.session.setConfigOption, { sessionId: sessionId!, configId: "model", value: id }))).configOptions);
        using = chosen = id;
      } catch (error) {
        if (error instanceof RequestError && error.code === WRONG_PARAMS) throw new UnknownModel(`OpenCode does not offer the model ${id} ${key ? "on this account" : "without a key"}`);
        throw error;
      }
    }

    // All calls of a prompt come as one, because that is how OpenCode counts them.
    async function count(began: number, usage: TokenCounts | null | undefined) {
      const { answer, firstAt, toolMs, costUsd: total } = events.end();
      const before = session.state.costUsd ?? 0;
      const costUsd = total === null ? undefined : Math.max(0, total - before);
      if (total !== null) await session.remember({ costUsd: total });
      if (usage || costUsd) {
        const cachedTokens = usage?.cachedReadTokens ?? 0;
        const cacheWriteTokens = usage?.cachedWriteTokens ?? 0;
        const thinkingTokens = usage?.thoughtTokens ?? 0;
        calls.add({
          kind: "call",
          model: using,
          inputTokens: (usage?.inputTokens ?? 0) + cachedTokens + cacheWriteTokens,
          cachedTokens,
          cacheWriteTokens,
          outputTokens: (usage?.outputTokens ?? 0) + thinkingTokens,
          thinkingTokens,
          waitMs: (firstAt ?? Date.now()) - began,
          totalMs: Math.max(0, Date.now() - began - toolMs),
          costUsd,
        });
      }
      return answer;
    }

    async function read(messages: TurnMessage[]) {
      const ids = messages.map(({ id }) => id);
      if (ids.length) await session.remember({ read: [...(session.state.read ?? []), ...ids] });
      inbox.read(ids);
    }

    // False when the message has to wait for the next prompt.
    async function steer(message: TurnMessage) {
      if (message.agentModel) {
        wanted = message.agentModel;
        await choose(wanted).catch((error) => console.error(`The model could not be changed: ${wordsOf(error)}`));
      }
      if (!inbox.unread().includes(message)) return true;
      try {
        const reply = await answered(
          agent.request<{ outcome?: string }>(STEER, { sessionId, prompt: [{ type: "text", text: message.text }], _meta: { steering: { idleBehavior: "promptRequired" } } }),
        );
        if (reply.outcome !== "injected") return false;
        await read([message]);
        return true;
      } catch (error) {
        // Without steering, the work stops and goes on with the message.
        console.error(`OpenCode did not take a message during its work: ${wordsOf(error)}`);
        cancel();
        return false;
      }
    }

    // One prompt with what is there, and what comes until it is answered.
    async function ask(text: string): Promise<FinishReport | null> {
      const messages = inbox.unread();
      for (const { agentModel } of messages) if (agentModel) wanted = agentModel;
      // Without a key everything that is offered is free, but a session that had one goes on asking for it until it is told a model.
      const next = wanted ?? (key ? null : free);
      if (next) await choose(next);
      const said = [text, ...messages.map((message) => message.text)].filter(Boolean);
      const blocks = (said.length ? said : ["Continue with the work."]).map((each): ContentBlock => ({ type: "text", text: each }));
      const began = Date.now();
      const over = new AbortController();
      events.begin();
      prompting = true;
      working = false;
      const running = answered(agent.request(methods.agent.session.prompt, { sessionId: sessionId!, prompt: blocks })).finally(() => {
        prompting = false;
        over.abort();
      });
      running.catch(() => {});
      if (signal.aborted || taken.aborted) cancel();
      await start();
      await read(messages);
      let gaveWay = false;
      const steering = (async () => {
        while (!over.signal.aborted) {
          const [message] = inbox.unread();
          if (!message) await inbox.arrival(over.signal);
          else if (!(await steer(message))) {
            gaveWay = true;
            return;
          }
        }
      })();
      try {
        const { stopReason, usage } = (await running) as PromptResponse & { usage?: TokenCounts | null };
        const answer = await count(began, usage);
        await steering;
        if (stopReason === "cancelled" && gaveWay && !taken.aborted && !signal.aborted) return null;
        if (stopReason !== "end_turn") return failed(ENDINGS[stopReason] ?? `OpenCode ended with ${stopReason}`);
        return answer.trim() ? { outcome: "done", response: answer } : failed("The agent ended without a response");
      } catch (error) {
        await count(began, null);
        // OpenCode keeps a prompt before it asks the model, also when that is refused. Not when it ended or did not understand it.
        const kept = working || (error instanceof RequestError && error.code !== WRONG_PARAMS);
        if (!kept) await session.remember({ unsent: said.join("\n\n") });
        return failureOf(error);
      } finally {
        clearTimeout(killer);
        killer = undefined;
      }
    }

    signal.addEventListener("abort", cancel);
    taken.addEventListener("abort", cancel);
    try {
      await openSession();
      observe({ type: "started" });
      for (let text = prompt, first = true; ; text = "", first = false) {
        signal.throwIfAborted();
        if (taken.aborted) return null;
        if (!text && first && !inbox.unread().length) return NOTHING_LEFT;
        const report = await ask(text);
        signal.throwIfAborted();
        if (taken.aborted && report?.outcome !== "done") return null;
        if (report?.outcome === "failed") return report;
        if (!report) continue;
        if (!taken.aborted) await checkInbox();
        if (taken.aborted || !inbox.unread().length) return report;
      }
    } catch (error) {
      signal.throwIfAborted();
      if (taken.aborted) return null;
      return failureOf(error);
    } finally {
      signal.removeEventListener("abort", cancel);
      taken.removeEventListener("abort", cancel);
      clearTimeout(killer);
      if (child.exitCode === null && child.signalCode === null && child.pid) {
        child.stdin.end();
        const waiting = new AbortController();
        await Promise.race([once(child, "exit"), after(CANCEL_LIMIT, null, { signal: waiting.signal }).catch(() => null)]);
        waiting.abort();
        child.kill("SIGKILL");
      }
      relay?.close();
    }
  }
}
