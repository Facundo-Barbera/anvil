import { S3Client } from "@aws-sdk/client-s3";
import type { OpenSession } from "../contracts/pr9.js";
import { handOverConfig, S3ObjectStore, ThreadWorkspace } from "../lifecycle/index.js";

const STATE_DIRECTORY = "/var/lib/anvil";

export const openSession: OpenSession = async ({ threadId, cwd, user, storage }) => {
  const client = new S3Client({ region: storage.region, credentials: storage.credentials });
  const workspace = new ThreadWorkspace({
    threadId,
    cwd,
    stateDir: STATE_DIRECTORY,
    objects: new S3ObjectStore(client, storage.bucket),
    user,
  });
  let { sessionId } = await workspace.open();

  return {
    get sessionId() {
      return sessionId;
    },
    store: workspace.sessionStore,
    beforeStart: (environment) => handOverConfig(environment, user),
    async observe(message) {
      if ("session_id" in message && message.session_id) sessionId = message.session_id;
      await workspace.observe(message);
    },
    save: (turnId) => workspace.save(turnId),
  };
};
