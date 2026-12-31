import "server-only";
import { z } from "zod";
import { once } from "@/lib/once";
import type { AwsAccess } from "@/lib/router/aws";
import { adminClient } from "@/lib/supabase/admin";
import { artifactKey, attachmentKey, type Attachment, type NewArtifact } from "@anvil/protocol";

const LINK_SECONDS = 300;
const TRANSFER_SECONDS = 3600;
const PAGE_SIZE = 50;
const SHOWN_INLINE = new Set(["image/png", "image/jpeg", "image/webp", "image/gif", "text/plain"]);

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
    const [{ GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client }, { getSignedUrl }] = await Promise.all([
      import("@aws-sdk/client-s3"),
      import("@aws-sdk/s3-request-presigner"),
    ]);
    return { GetObjectCommand, HeadObjectCommand, PutObjectCommand, getSignedUrl, s3: new S3Client({ ...access, requestChecksumCalculation: "WHEN_REQUIRED" }) };
  });

  const download = async (key: string, { name, type }: Pick<Attachment, "name" | "type">, expiresIn: number) => {
    const { s3, getSignedUrl, GetObjectCommand } = await storage();
    const shown = SHOWN_INLINE.has(type) ? "inline" : "attachment";
    const file = new GetObjectCommand({
      Bucket: bucket,
      Key: key,
      ResponseContentType: type,
      ResponseContentDisposition: `${shown}; filename*=UTF-8''${encodeURIComponent(name.split("/").at(-1)!)}`,
    });
    return getSignedUrl(s3, file, { expiresIn });
  };

  const withLinks = (threadId: string, rows: StoredArtifact[]): Promise<ArtifactPage["items"]> => {
    const expiresAt = new Date(Date.now() + LINK_SECONDS * 1000).toISOString();
    return Promise.all(
      rows.map(async ({ id, name, type, size, sha256 }) => {
        const url = await download(artifactKey(threadId, id), { name, type }, LINK_SECONDS);
        return { name, type, size, sha256, url, expiresAt };
      }),
    );
  };

  return {
    withLinks,

    async uploadUrl(id: string) {
      const { s3, getSignedUrl, PutObjectCommand } = await storage();
      return getSignedUrl(s3, new PutObjectCommand({ Bucket: bucket, Key: attachmentKey(id) }), { expiresIn: TRANSFER_SECONDS });
    },

    attachmentUrl: (item: Attachment) => download(attachmentKey(item.id), item, TRANSFER_SECONDS),

    artifactUrl: (threadId: string, { id, ...file }: Pick<NewArtifact, "id" | "name" | "type">) =>
      download(artifactKey(threadId, id), file, LINK_SECONDS),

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
