import type { SDKMessage, SessionStore } from "@anthropic-ai/claude-agent-sdk";
import type { NewArtifact, SavedArtifacts } from "@anvil/protocol";
import type { RepositoryGrant } from "@anvil/protocol";

interface StorageAccess {
  bucket: string;
  region: string;
  credentials(): Promise<{
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    expiration: Date;
  }>;
}

export interface ThreadSession {
  readonly sessionId: string | null;
  readonly store: SessionStore;
  beforeStart(environment: Record<string, string | undefined>): void;
  observe(message: SDKMessage): Promise<void>;
  save(turnId: string): Promise<unknown>;
  saveCommits(): Promise<string | null>;
  saveArtifacts(paths: string[], record: (artifact: NewArtifact) => Promise<void>): Promise<SavedArtifacts>;
}

export type OpenSession = (input: {
  threadId: string;
  cwd: string;
  user: { uid: number; gid: number };
  storage: StorageAccess;
  repository: RepositoryGrant | null;
}) => Promise<ThreadSession>;
