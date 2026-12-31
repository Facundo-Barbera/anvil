import "server-only";
import { presigner } from "@/lib/router/presign";
import { invoker, type AwsAccess, type ThreadStorageAccess } from "@/lib/router/aws";
import { adminClient } from "@/lib/supabase/admin";
import type { Thread } from "@/lib/threads/types";
import { deliveryKey } from "@anvil/protocol";
import { asPerson } from "./as-person";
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
    if (error) throw new Error(`Loading the thread failed: ${error.code}`);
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
};

function invokeLambda(access: AwsAccess, name: string): InvokeAction {
  const invoke = invoker(access, name);
  return async (request) => {
    const reply = await invoke(request);
    if (!reply) throw new Error("The GitHub action did not answer");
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
  { functionName, storage }: { functionName: string; storage: ThreadStorageAccess },
) {
  const action = trustedActionWriteAccess(
    asPerson(invokeLambda(access, functionName)),
    signedBundles(storage),
  );
  return repositoryAccess(threadRepositories, grantedWriteAccess(action, writeLog));
}
