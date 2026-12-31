import { execFile } from "node:child_process";
import { rm } from "node:fs/promises";
import { promisify } from "node:util";
import { commandEnvironment, DISPLAY, type AgentUser } from "./environment.js";
import { isolated, type Isolated } from "./isolated.js";

const run = promisify(execFile);

export function desktopOf(user: AgentUser) {
  let screen: Isolated | null = null;
  let changing = false;

  async function open() {
    await run("dnf", ["install", "-y", "-q", "tigervnc-server"]);
    await rm("/tmp/.X1-lock", { force: true });
    await rm("/tmp/.X11-unix/X1", { force: true });
    const started = isolated(
      user,
      ["Xvnc", DISPLAY, "-localhost", "-SecurityTypes", "None", "-geometry", "1440x900", "-AlwaysShared"],
      { env: commandEnvironment(user, true, null), clean: (text) => text },
    );
    screen = started;
    void started.ended.then(({ output }) => {
      if (screen === started) console.error(`The desktop ended: ${output}`);
      screen = null;
    });
  }

  return async function show(wanted: boolean) {
    if (changing || wanted === Boolean(screen)) return;
    changing = true;
    try {
      if (wanted) await open();
      else {
        const ending = screen;
        screen = null;
        ending?.stop();
      }
    } catch (error) {
      console.error("The desktop could not be opened", error instanceof Error ? error.message : "unknown");
    } finally {
      changing = false;
    }
  };
}
