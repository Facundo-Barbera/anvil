import "server-only";
import { databaseError, PassingError } from "../passing";
import { presigner } from "../router/presign";
import { invoker, type AwsAccess, type ThreadStorageAccess } from "../router/aws";
import { adminClient } from "../supabase/admin";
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
    const { data, error } = await adminClient()
      .from("threads")
      .select("*, project:projects(deliver_to_default)")
      .eq("id", threadId)
      .maybeSingle<Thread & { project: { deliver_to_default: boolean } | null }>();
    if (error) throw databaseError("Loading the thread", error);
    return (
      data && {
        threadId: data.id,
        ownerId: data.owner_id,
        title: data.title,
        state: data.state,
        stateVersion: data.state_version,
        repository: data.repository,
        access: data.access,
        latestPlan: plan(data.latest_plan_version, data.latest_plan_sha256),
        approvedPlan: plan(data.approved_plan_version, data.approved_plan_sha256),
        delivery: data.delivery,
        deliverToDefault: data.project?.deliver_to_default ?? false,
      }
    );
  },

  async published({ threadId, stateVersion }, commit) {
    const { data, error } = await adminClient()
      .from("published_deliveries")
      .select("published")
      .match({ thread_id: threadId, state_version: stateVersion, commit })
      .maybeSingle<{ published: Published }>();
    if (error) throw databaseError("Looking for an earlier push", error);
    return data?.published ?? null;
  },

  async keepPublished({ threadId, stateVersion }, commit, published) {
    const { error } = await adminClient()
      .from("published_deliveries")
      .upsert({ thread_id: threadId, state_version: stateVersion, commit, published }, { ignoreDuplicates: true });
    if (error) console.error(`What was pushed for ${threadId} was not kept: ${error.code || "no answer"}`);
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
