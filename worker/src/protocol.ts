export type Profile = "code" | "devserver";
export type Model = "sonnet" | "opus";

export type SecretCredentials = {
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken: string;
};

export type BootGrant = {
  threadId: string;
  prompt: string;
  model: Model;
  limitMs: number;
  workerToken: string;
  claude: {
    secretId: string;
    region: string;
    credentials: SecretCredentials;
  };
};

export type FailureCode =
  | "boot_failed"
  | "agent_error"
  | "time_limit"
  | "rate_limited"
  | "profile_unavailable"
  | "access_unavailable";

export type Failure = {
  code: FailureCode;
  message: string;
  resetsAt?: string;
};

export type FinishReport =
  | { outcome: "done"; response: string }
  | { outcome: "failed"; failure: Failure };

export type HeartbeatReply = { continue: boolean };
