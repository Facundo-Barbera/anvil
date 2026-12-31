import { createHmac, timingSafeEqual } from "node:crypto";
import { answer, isRecord } from "@/lib/http";
import { recipesChanged } from "@/lib/recipes/advance";

export const maxDuration = 300;

const EVENTS = ["check_suite", "check_run", "workflow_run", "deployment_status", "push"];
// These also say that something started, which nobody waits for.
const COMPLETED = ["check_suite", "check_run", "workflow_run"];

// Without a secret everyone can call this. All it does then is look again at GitHub, which says itself what happened.
function isGitHub(headers: Headers, body: string) {
  const secret = process.env.GITHUB_WEBHOOK_SECRET;
  if (!secret) return true;
  const expected = Buffer.from(`sha256=${createHmac("sha256", secret).update(body).digest("hex")}`);
  const given = Buffer.from(headers.get("x-hub-signature-256") ?? "");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

function read(body: string): unknown {
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}

// Something happened in a repository, so the flows that wait for it go on now and not at the next tick.
export async function POST(request: Request) {
  const body = await request.text();
  if (!isGitHub(request.headers, body)) return answer({ code: "unauthorized" }, 401);
  const payload = read(body);
  if (!isRecord(payload)) return answer({ code: "invalid_input" }, 400);

  const repository = isRecord(payload.repository) ? payload.repository.full_name : null;
  const event = request.headers.get("x-github-event") ?? "";
  const isOver = !COMPLETED.includes(event) || payload.action === "completed";
  if (EVENTS.includes(event) && isOver && typeof repository === "string") recipesChanged(repository);
  return answer({ ok: true });
}
