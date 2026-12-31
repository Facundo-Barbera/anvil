import { readFile } from "node:fs/promises";
import { createContext, Script } from "node:vm";
import wasmfile from "@jitl/quickjs-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSSyncVariant } from "quickjs-emscripten-core";

// Node has it, and its types do not say so.
declare const WebAssembly: { compile(bytes: Uint8Array): Promise<object> };
// Its types describe the CommonJS build, and Node loads the other one.
const variant = wasmfile as unknown as QuickJSSyncVariant;

// Protection against a mistake in a script, and not a limit on what it may run: a pass only decides, and takes a few
// milliseconds. What it waits for does not count.
const SCRIPT_MS = 3_000;
const MEMORY_BYTES = 128 * 1024 * 1024;
const STACK_BYTES = 128 * 1024;
const MESSAGE_CHARACTERS = 4 * 1024 * 1024;

const FILE = "recipe.js";

// What a script did wrong, in words for whoever wrote it.
export class ScriptError extends Error {}

export type Code = {
  source: string;
  // The code of anvil that runs with it, as it was when the recipe was saved. See helpers.ts.
  helpers: string;
};

// Its .wasm file is compiled once, and each engine starts from that. The package says where the file is, because a build
// that sees its name here takes it for a module of its own.
let compiled: Promise<object> | undefined;
async function compile() {
  let file = "";
  const locateFile = (name: string, folder: string) => (file = `${folder}${name}`);
  await newQuickJSWASMModuleFromVariant(newVariant(variant, { emscriptenModule: { locateFile } }));
  return WebAssembly.compile(await readFile(file.startsWith("file:") ? new URL(file) : file));
}
async function newEngine() {
  compiled ??= compile();
  // One that failed is tried again by the next script.
  const wasmModule = await compiled.catch((error) => {
    compiled = undefined;
    throw error;
  });
  return newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmModule }));
}

// QuickJS can stop a loop, but not what it does natively, such as looking through an array of a made-up length. V8 can
// stop both, because all of it is WebAssembly. This is only its clock: no code of a script ever reaches node:vm.
const watched = createContext({ work: null as (() => void) | null });
const runWork = new Script("work()");

type Failure = { name?: string; message?: string; stack?: string };

function explain(failure: unknown) {
  const { name, message, stack } = (typeof failure === "object" && failure ? failure : { message: String(failure) }) as Failure;
  const place = /recipe\.js:(\d+)(?::(\d+))?/.exec(stack ?? "");
  const where = place ? ` (line ${place[1]}${place[2] ? `, column ${place[2]}` : ""})` : "";
  return `${name && name !== "Error" ? `${name}: ` : ""}${message ?? "it failed without saying why"}${where}`;
}

// Loads a script into an engine of its own and starts it with an order. The script answers through hear, now and after
// each reply. The engine is QuickJS in WebAssembly: it has no process, network, files or environment, and gets nothing of
// this server but the text of the replies. It is never used again. So all it holds goes with it, also the promises that
// never end, and a script that broke its engine broke only that.
export async function openScript({ source, helpers }: Code, order: unknown, hear: (message: unknown) => void) {
  const engine = await newEngine();
  const runtime = engine.newRuntime();
  runtime.setMemoryLimit(MEMORY_BYTES);
  runtime.setMaxStackSize(STACK_BYTES);
  runtime.setModuleLoader(
    (name) => {
      if (name === "anvil") return helpers;
      if (name === FILE) return source;
      return { error: new Error(`There is no module named "${name}". A recipe can only import from "anvil"`) };
    },
    (_from, name) => name,
  );
  const context = runtime.newContext();

  let left = SCRIPT_MS;
  let ended: ScriptError | null = null;
  function run(work: () => void) {
    if (ended) throw ended;
    const from = performance.now();
    try {
      watched.work = work;
      runWork.runInContext(watched, { timeout: Math.max(1, Math.ceil(left)) });
    } catch (error) {
      if (error instanceof ScriptError) ended = error;
      else if ((error as { code?: string }).code === "ERR_SCRIPT_EXECUTION_TIMEOUT") {
        ended = new ScriptError(
          `The script does not stop: it ran for ${SCRIPT_MS / 1000} seconds. Look for a loop that never ends. Work that takes long belongs in a thread, or in a step on a machine`,
        );
      } else ended = new ScriptError(`The script broke its engine: ${error instanceof Error ? error.message : "unknown"}. Look for a recursion or a value without end`);
      throw ended;
    } finally {
      watched.work = null;
      left -= performance.now() - from;
    }
  }
  function settle() {
    const { error } = runtime.executePendingJobs();
    if (error) throw new ScriptError(explain(context.dump(error)));
  }
  function evaluate(code: string) {
    const result = context.evalCode(code, "anvil.js", { type: "module" });
    if (result.error) throw new ScriptError(explain(context.dump(result.error)));
    settle();
    const state = context.getPromiseState(result.value);
    if (state.type === "rejected") throw new ScriptError(explain(context.dump(state.error)));
    if (state.type === "pending") throw new ScriptError("The script never finished loading: an await outside of its jobs waits for something that does not come");
  }

  const send = context.newFunction("send", (message) => {
    const length = context.getNumber(context.getProp(message, "length"));
    if (length > MESSAGE_CHARACTERS) {
      return { error: context.newError(`This is too much to hand over at once: ${length} characters, and ${MESSAGE_CHARACTERS} is the most`) };
    }
    hear(JSON.parse(context.getString(message)));
    return undefined;
  });
  let receive: typeof send | undefined;
  run(() => {
    context.setProp(context.global, "send", send);
    evaluate('import "anvil";');
    // The helpers left it there, and it is taken away before the script loads.
    receive = context.getProp(context.global, "receive");
    evaluate("delete globalThis.receive;");
    evaluate(`import { engine } from "anvil"; import recipe from "${FILE}"; engine.open(recipe, ${JSON.stringify(JSON.stringify(order))});`);
  });

  return {
    // Gives the script what it asked for, and lets it go on.
    reply: (replies: unknown[]) =>
      run(() => {
        const result = context.callFunction(receive!, context.undefined, context.newString(JSON.stringify(replies)));
        if (result.error) throw new ScriptError(explain(context.dump(result.error)));
        settle();
      }),
  };
}
