import "server-only";
import { z } from "zod";
import { answeredAs } from "@/lib/file-kind";
import { once } from "@/lib/once";
import type { AwsAccess } from "@/lib/router/aws";
import { presigner } from "@/lib/router/presign";
import { adminClient } from "@/lib/supabase/admin";
import { artifactKey, attachmentKey, type Attachment, type NewArtifact } from "@anvil/protocol";

const LINK_SECONDS = 300;
const TRANSFER_SECONDS = 3600;
const PAGE_SIZE = 50;

export const attachment: z.ZodType<Attachment> = z.strictObject({
  id: z.uuid(),
  name: z.string().regex(/^(?!\.{1,2}$)[^/\p{Cc}]+$/u),
  type: z.string(),
  size: z.int().nonnegative(),
});

const newArtifact = z.strictObject({
  id: z.uuid(),
  name: z.string().min(1).regex(/^\P{Cc}+$/u),
  type: z.string().regex(/^[\w.+-]{1,100}\/[\w.+-]{1,100}$/),
  size: z.int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export const ARTIFACT_COLUMNS = "seq, id, name, type, size, sha256";
export type StoredArtifact = NewArtifact & { seq: number };

export type ArtifactPage = {
  items: (Omit<NewArtifact, "id"> & { url: string; expiresAt: string })[];
  nextCursor: string | null;
};

export function artifactStore(access: AwsAccess, bucket: string) {
  const storage = once(async () => {
    const { HeadObjectCommand, S3Client } = await import("@aws-sdk/client-s3");
    return { HeadObjectCommand, s3: new S3Client(access) };
  });
  const signing = presigner(access, bucket);

  const withLinks = async (threadId: string, rows: StoredArtifact[]): Promise<ArtifactPage["items"]> => {
    if (!rows.length) return [];
    const { sign, now } = await signing();
    const expiresAt = new Date(now + LINK_SECONDS * 1000).toISOString();
    return rows.map(({ id, name, type, size, sha256 }) => {
      const url = sign({ method: "GET", key: artifactKey(threadId, id), seconds: LINK_SECONDS, query: answeredAs({ name, type }, false) });
      return { name, type, size, sha256, url, expiresAt };
    });
  };

  return {
    async uploadUrl(id: string) {
      const { sign } = await signing();
      return sign({ method: "PUT", key: attachmentKey(id), seconds: TRANSFER_SECONDS });
    },

    async attachmentUrl(item: Attachment) {
      const { sign } = await signing();
      return sign({ method: "GET", key: attachmentKey(item.id), seconds: TRANSFER_SECONDS, query: answeredAs(item, true) });
    },

    // For the viewer: one address that the browser shows, and one that it saves.
    async links() {
      const { sign, now, endsAt } = await signing();
      const expiresAt = new Date(Math.min(now + TRANSFER_SECONDS * 1000, endsAt)).toISOString();
      return (key: string, file: Pick<Attachment, "name" | "type">) => {
        const address = (saved: boolean) => sign({ method: "GET", key, seconds: TRANSFER_SECONDS, query: answeredAs(file, saved) });
        return { url: address(false), download: address(true), expiresAt };
      };
    },

    async record(threadId: string, value: unknown) {
      const artifact = newArtifact.safeParse(value);
      if (!artifact.success) return false;
      const { s3, HeadObjectCommand } = await storage();
      const { ContentLength } = await s3.send(
        new HeadObjectCommand({ Bucket: bucket, Key: artifactKey(threadId, artifact.data.id) }),
      );
      if (ContentLength !== artifact.data.size) return false;
      const { error } = await adminClient()
        .from("artifacts")
        .insert({ ...artifact.data, thread_id: threadId });
      if (error && error.code !== "23505") throw new Error(`Storing the artifact failed: ${error.code}`);
      return true;
    },

    async list(threadId: string, { type, cursor }: { type?: string; cursor?: string }): Promise<ArtifactPage> {
      let query = adminClient()
        .from("artifacts")
        .select(ARTIFACT_COLUMNS)
        .eq("thread_id", threadId)
        .order("seq")
        .limit(PAGE_SIZE + 1);
      if (type) query = query.eq("type", type);
      if (cursor && /^\d{1,18}$/.test(cursor)) query = query.gt("seq", cursor);
      const { data, error } = await query.returns<StoredArtifact[]>();
      if (error) throw new Error(`Listing the artifacts failed: ${error.code}`);

      const page = data.slice(0, PAGE_SIZE);
      return {
        items: await withLinks(threadId, page),
        nextCursor: data.length > PAGE_SIZE ? String(page.at(-1)!.seq) : null,
      };
    },
  };
}

export type ArtifactStore = ReturnType<typeof artifactStore>;
