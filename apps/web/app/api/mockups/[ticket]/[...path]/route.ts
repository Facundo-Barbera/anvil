import { connection } from "@anvil/server/router/server";

const whole = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

// The files of one version of a mockup. Its address is the permission, see packages/server/src/mockups/files.ts: the frame has
// no origin and so no session to send.
export async function GET(request: Request, { params }: RouteContext<"/api/mockups/[ticket]/[...path]">) {
  const { ticket, path } = await params;
  const files = connection()?.mockups;
  if (!files) return new Response("The storage is not connected.", { status: 503 });
  return files.open(whole(ticket), path.map(whole).join("/"), request.headers.get("host") ?? new URL(request.url).host);
}
