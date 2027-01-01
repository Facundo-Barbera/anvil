// Where git on a machine finds GitHub. The port is fixed, because a clone keeps it when the machine starts again.
export const gitHubRelay = { host: "127.0.0.1", port: 9418, url: "http://127.0.0.1:9418" };

// Where the relay finds anvil. git/<owner>/<name>.git and api follow it.
export const gitHubProxy = "/api/proxy";

export type ProxyPermission = "contents" | "actions" | "checks" | "pull_requests";

// For one operation. missing says what the account did not accept yet, and where it can.
export type ProxyToken = { token: string; missing: string | null };
