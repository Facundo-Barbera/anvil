export interface ThreadStorage {
  bucket: string;
  region: string;
  credentials(): Promise<{
    accessKeyId: string;
    secretAccessKey: string;
    sessionToken: string;
    expiration: Date;
  }>;
}

export interface TurnGrant {
  threadId: string;
  turnId: string;
  purpose: "turn" | "save";
  storage: ThreadStorage;
}

export interface RepositoryWorkspace {
  base: string;
  clone(directory: string, base: string): Promise<void>;
}
