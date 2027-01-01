import { randomUUID } from "node:crypto";
import { Readable } from "node:stream";
import { passingFiles } from "@anvil/protocol";
import { once } from "../once";
import type { AwsAccess } from "../router/aws";
import { presigner } from "../router/presign";

const LINK_SECONDS = 900;

// Keeps an answer of GitHub that is too large for an answer of AWS, and says where it is. AWS ends one at 200 MB and
// sends all but its first 6 MB slowly. The bucket deletes these files after a day.
export function passingFileStore(access: AwsAccess, bucket: string) {
  const storage = once(async () => {
    const [{ S3Client }, { Upload }] = await Promise.all([import("@aws-sdk/client-s3"), import("@aws-sdk/lib-storage")]);
    return { Upload, s3: new S3Client(access) };
  });
  const signing = presigner(access, bucket);

  return async (body: AsyncIterable<Uint8Array>) => {
    const key = `${passingFiles}${randomUUID()}`;
    const { Upload, s3 } = await storage();
    await new Upload({ client: s3, partSize: 8 * 1024 * 1024, params: { Bucket: bucket, Key: key, Body: Readable.from(body) } }).done();
    const { sign } = await signing();
    return sign({ method: "GET", key, seconds: LINK_SECONDS });
  };
}

export type KeepPassing = ReturnType<typeof passingFileStore>;
