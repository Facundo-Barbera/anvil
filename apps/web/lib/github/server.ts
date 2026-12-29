import "server-only";
import { InvokeCommand, LambdaClient, type LambdaClientConfig } from "@aws-sdk/client-lambda";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import type { ThreadStorageAccess } from "@/lib/router/aws";
import { adminClient } from "@/lib/supabase/admin";
import type { Thread } from "@/lib/threads/types";
import { deliveryKey } from "@anvil/protocol";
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
        title: data.title,
        state: data.state,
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

function invokeLambda(lambda: LambdaClient, name: string): InvokeAction {
  return async (request) => {
    const { FunctionError, Payload } = await lambda.send(
      new InvokeCommand({ FunctionName: name, Payload: JSON.stringify(request) }),
    );
    if (FunctionError || !Payload) throw new Error("The GitHub action did not answer");
    return JSON.parse(Payload.transformToString());
  };
}

function signedBundles(storage: ThreadStorageAccess): BundleStore {
  return {
    async downloadUrl(threadId, commit) {
      const { expiration, ...credentials } = await storage.issue(threadId);
      const s3 = new S3Client({
        region: storage.region,
        credentials: { ...credentials, expiration: new Date(expiration) },
      });
      const file = new GetObjectCommand({ Bucket: storage.bucket, Key: deliveryKey(threadId, commit) });
      return getSignedUrl(s3, file, { expiresIn: LINK_SECONDS });
    },
  };
}

export function gitHubRepositories(
  access: Pick<LambdaClientConfig, "region" | "credentials">,
  { functionName, storage }: { functionName: string; storage: ThreadStorageAccess },
) {
  const action = trustedActionWriteAccess(
    invokeLambda(new LambdaClient(access), functionName),
    signedBundles(storage),
  );
  return repositoryAccess(threadRepositories, grantedWriteAccess(action, writeLog));
}
