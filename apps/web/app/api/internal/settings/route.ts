import { answer } from "@anvil/server/http";
import { storeSettings } from "@anvil/server/settings";
import { isBackend } from "./caller";

// The backend asks for it after each release, and when it finds no settings. It gets them from AWS, never from here.
export async function POST(request: Request) {
  if (!isBackend(request.headers)) return answer({ code: "unauthorized" }, 401);
  await storeSettings();
  return answer({ ok: true });
}
