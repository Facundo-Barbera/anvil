import type { RepositoryErrorCode } from "../errors";

export interface WorkspaceToken {
  cloneUrl: string;
  token: string;
  expiresAt: string;
}

export interface Published {
  branch: string;
  pullRequestUrl: string | null;
}

export interface PublishRequest {
  action: "publish";
  repository: string;
  commit: string;
  branch: string;
  bundleUrl: string;
  pullRequest: { title: string; body: string; base?: string; draft: boolean } | null;
}

export type ActionRequest = { action: "read-token"; repository: string } | PublishRequest;

export type ActionResponse<T> =
  | { ok: true; result: T }
  | { ok: false; code: RepositoryErrorCode; message: string };
