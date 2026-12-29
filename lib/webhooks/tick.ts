import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { deliverDue } from "./deliver";

const digest = (value: string) => createHash("sha256").update(value).digest();

export async function handleTick(request: Request) {
  const token = process.env.ANVIL_SWEEPER_TOKEN;
  const given = request.headers.get("authorization") ?? "";
  if (!token || !timingSafeEqual(digest(given), digest(`Bearer ${token}`))) {
    return Response.json({ code: "unauthorized" }, { status: 401 });
  }
  return Response.json(await deliverDue(), { headers: { "Cache-Control": "no-store" } });
}
