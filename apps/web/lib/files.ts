import "server-only";
import { artifactKey, attachmentKey, type Attachment } from "@anvil/protocol";
import type { ViewerFile } from "@anvil/ui/viewer";
import { kindOf } from "@anvil/server/file-kind";
import { connection } from "@anvil/server/router/server";

export type StoredFile = Attachment & { thread_id: string };

// Signs the links of everything that one answer shows, so that no file and no picture asks the website for its own.
// Without a link a file is still listed, and the page asks again when somebody opens it.
export async function filesToView(any: boolean) {
  const links = any
    ? await connection()
        ?.artifacts.links()
        .catch((error) => void console.error(`Signing the links of files failed: ${error instanceof Error ? error.name : "unknown error"}`))
    : null;
  const file = (key: string, { id, name, type, size }: Attachment): ViewerFile => ({
    id, name, size,
    kind: kindOf({ name, type }),
    link: links?.(key, { name, type }) ?? null,
  });
  return {
    artifact: (item: StoredFile) => file(artifactKey(item.thread_id, item.id), item),
    attachment: (item: Attachment) => file(attachmentKey(item.id), item),
  };
}

export type FilesToView = Awaited<ReturnType<typeof filesToView>>;
