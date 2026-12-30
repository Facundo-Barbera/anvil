import { threads } from "@/lib/delegation/sources";
import { answer } from "@/lib/http";
import { requireAccess } from "@/lib/session";

export async function GET() {
  const { id } = await requireAccess("passkey");
  return answer(await threads.list(id));
}
