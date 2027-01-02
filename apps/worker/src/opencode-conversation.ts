import { execFile, spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { toFile, type Conversation, type ConversationPlace, type Slot } from "../lifecycle/index.js";
import type { AgentUser } from "./environment.js";

const DATA = fileURLToPath(new URL("./opencode-data.js", import.meta.url));

// read has the messages of people that the agent read, and costUsd what the session has cost, as OpenCode adds it up.
type Known = { sessionId: string | null; read: string[]; costUsd: number };

// The conversation of OpenCode, which is in one SQLite database in the home of the agent. A copy of it is saved with every
// snapshot of the files, so a machine that is lost during a turn goes back to where that turn began.
export class OpenCodeConversation implements Conversation {
  readonly database: string;
  readonly #user: AgentUser;
  readonly #place: ConversationPlace;
  readonly #file: string;
  #known: Known | null = null;

  constructor(user: AgentUser, place: ConversationPlace) {
    this.#user = user;
    this.#place = place;
    this.#file = path.join(place.stateDir, "opencode.json");
    this.database = path.join(user.home, ".local/share/opencode/opencode.db");
  }

  async forgetLogins() {
    await this.#data("forget");
  }

  // How many of the messages that it got the agent did not read yet.
  async waiting(sessionId: string) {
    return Number(await this.#data("waiting", sessionId));
  }

  async known(): Promise<Known> {
    this.#known ??= await readFile(this.#file, "utf8").then(
      (text) => JSON.parse(text) as Known,
      (error: NodeJS.ErrnoException) => {
        if (error.code === "ENOENT") return { sessionId: null, read: [], costUsd: 0 };
        throw error;
      },
    );
    return this.#known;
  }

  async note(change: Partial<Known>) {
    this.#known = { ...(await this.known()), ...change };
    await writeFile(`${this.#file}.partial`, JSON.stringify(this.#known), { flush: true, mode: 0o600 });
    await rename(`${this.#file}.partial`, this.#file);
  }

  async holds(sessionId: string, ids: string[]) {
    const { read } = await this.known();
    return ids.filter((id) => read.includes(id));
  }

  async check(sessionId: string) {
    await this.waiting(sessionId);
  }

  async save(slot: Slot) {
    const copy = path.join(this.#place.stateDir, "opencode.db.gz");
    try {
      await toFile({ dir: this.#user.home, user: this.#user }, process.execPath, [DATA, "copy", this.database], copy);
      await this.#place.objects.putFile(this.#key(slot, "db.gz"), copy);
      await this.#place.objects.put(this.#key(slot, "json"), JSON.stringify(await this.known()));
    } finally {
      await rm(copy, { force: true });
    }
  }

  async restore(slot: Slot) {
    const copy = path.join(this.#place.stateDir, "opencode.db.gz");
    try {
      await this.#place.objects.getFile(this.#key(slot, "db.gz"), copy);
      const child = spawn(process.execPath, [DATA, "put", this.database], { ...this.#as, stdio: ["pipe", "ignore", "ignore"] });
      const ended = new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => (code === 0 ? resolve() : reject(new Error("The conversation of OpenCode could not be restored"))));
      });
      await Promise.all([pipeline(createReadStream(copy), child.stdin), ended]);
      await this.note(JSON.parse(await this.#place.objects.read(this.#key(slot, "json"))) as Known);
    } finally {
      await rm(copy, { force: true });
    }
  }

  #key = (slot: Slot, end: string) => `${this.#place.prefix}opencode/${slot}.${end}`;

  get #as() {
    const { uid, gid, home } = this.#user;
    return { uid, gid, cwd: home, env: { PATH: "/usr/bin:/bin", HOME: home } };
  }

  async #data(what: string, ...more: string[]) {
    const { stdout } = await promisify(execFile)(process.execPath, [DATA, what, this.database, ...more], this.#as);
    return stdout;
  }
}
