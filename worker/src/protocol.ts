export type Profile = "code" | "devserver";
export type Model = "sonnet" | "opus";

export type SecretCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
};

type Grant = {
  threadId: string;
  turnId: string;
  workerToken: string;
  storage: { bucket: string; region: string };
};

export type TurnGrant = Grant & {
  purpose: "turn";
  prompt: string;
  model: Model;
  limitMs: number;
  claude: {
    secretId: string;
    region: string;
    credentials: SecretCredentials;
  };
};

export type SaveGrant = Grant & { purpose: "save" };

export type BootGrant = TurnGrant | SaveGrant;

export type NextReply = { turn: TurnGrant | null };

export type StorageReply = SecretCredentials & { expiration: string };

export type FailureCode =
  | "boot_failed"
  | "agent_error"
  | "time_limit"
  | "rate_limited"
  | "profile_unavailable"
  | "access_unavailable"
  | "approval_unavailable";

export type Failure = {
  code: FailureCode;
  message: string;
  resetsAt?: string;
};

export type FinishReport =
  | { outcome: "done"; response: string }
  | { outcome: "failed"; failure: Failure };

export type HeartbeatReply = { continue: boolean };
