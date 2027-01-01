import "server-only";
import { row, rows } from "../database/client";
import { sql } from "../database/sql";
import { PassingError } from "../passing";
import { presigner } from "../router/presign";
import { invoker, type AwsAccess, type ThreadStorageAccess } from "../router/aws";
import type { Thread } from "../threads/types";
import { deliveryKey, type Published } from "@anvil/protocol";
import { asPerson } from "./as-person";
import { passingFileStore } from "./passing-files";
import { repositoryAccess, type ThreadRepositoryStore } from "./service";
import { grantedWriteAccess, trustedActionWriteAccess, type BundleStore, type InvokeAction } from "./write-access";
import { writeLog } from "./write-grants";

const LINK_SECONDS = 900;

const plan = (version: number | null, sha256: string | null) =>
  version !== null && sha256 !== null ? { version, sha256 } : null;

const threadRepositories: ThreadRepositoryStore = {
  async load(threadId) {
    const thread = await row<Thread & { deliver_to_default: boolean | null }>("Loading the thread", sql`
      select t.*, p.deliver_to_default from threads t left join projects p on p.id = t.project_id where t.id = ${threadId}`);
    return (
      thread && {
        threadId: thread.id,
        ownerId: thread.owner_id,
        title: thread.title,
        state: thread.state,
        stateVersion: thread.state_version,
        repository: thread.repository,
        access: thread.access,
        latestPlan: plan(thread.latest_plan_version, thread.latest_plan_sha256),
        approvedPlan: plan(thread.approved_plan_version, thread.approved_plan_sha256),
        delivery: thread.delivery,
        deliverToDefault: thread.deliver_to_default ?? false,
      }
    );
  },

  async published({ threadId, stateVersion }, commit) {
    const known = await row<{ published: Published }>("Looking for an earlier push", sql`
      select published from published_deliveries where thread_id = ${threadId} and state_version = ${stateVersion} and commit = ${commit}`);
    return known?.published ?? null;
  },

  async keepPublished({ threadId, stateVersion }, commit, published) {
    await rows("Keeping what was pushed", sql`
      insert into published_deliveries (thread_id, state_version, commit, published)
      values (${threadId}, ${stateVersion}, ${commit}, ${JSON.stringify(published)}) on conflict do nothing`).catch((error) => console.error(`${threadId}: ${error.message}`));
  },
};

function invokeLambda(access: AwsAccess, name: string): InvokeAction {
  const invoke = invoker(access, name).ask;
  return async (request) => {
    const reply = await invoke(request);
    if (!reply) throw new PassingError("The GitHub action did not answer");
    return reply as Awaited<ReturnType<InvokeAction>>;
  };
}

function signedBundles(storage: ThreadStorageAccess): BundleStore {
  return {
    async downloadUrl(threadId, commit) {
      const { expiration, ...credentials } = await storage.issue(threadId);
      const access = { region: storage.region, credentials: async () => ({ ...credentials, expiration: new Date(expiration) }) };
      const { sign } = await presigner(access, storage.bucket)();
      return sign({ method: "GET", key: deliveryKey(threadId, commit), seconds: LINK_SECONDS });
    },
  };
}

export function gitHubRepositories(
  access: AwsAccess,
  { functionName, storage, url }: { functionName: string; storage: ThreadStorageAccess; url: string },
) {
  const action = trustedActionWriteAccess(
    asPerson(invokeLambda(access, functionName)),
    signedBundles(storage),
  );
  return repositoryAccess(threadRepositories, grantedWriteAccess(action, writeLog), { url, keep: passingFileStore(access, storage.bucket) });
}
