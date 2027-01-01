const AGAIN_MS = 60_000;

// The settings that are not in the environment of the container, before it answers anybody. Asked again so that a new worker or a
// new key counts soon.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production" || process.env.VERCEL) return;
  const { takeSettings } = await import("@anvil/server/settings");
  if (!(await takeSettings())) throw new Error("There are no settings in Parameter Store");
  const again = () =>
    void takeSettings().catch((error) => console.error("The settings could not be read again", error instanceof Error ? error.message : "unknown"));
  setInterval(again, AGAIN_MS).unref();
}
