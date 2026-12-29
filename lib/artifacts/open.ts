import { ArtifactError, type Artifacts } from "./service";

const headers = { "Cache-Control": "private, no-store", "Referrer-Policy": "no-referrer" };

export async function openArtifact(artifacts: Pick<Artifacts, "open">, id: string) {
  try {
    const { url } = await artifacts.open(id);
    return new Response(null, { status: 303, headers: { ...headers, Location: url } });
  } catch (error) {
    if (!(error instanceof ArtifactError)) throw error;
    return Response.json({ code: error.code }, { status: 404, headers });
  }
}
