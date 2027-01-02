export const ORIGIN = "https://anvil.bixku.dev";

export const GITHUB_APP_URL = "https://github.com/apps/anvil-bixku/installations/new";

export const CLAUDE_ACCOUNTS_URL = `${ORIGIN}/settings/claude`;

export const OPENCODE_ACCOUNTS_URL = `${ORIGIN}/settings/opencode`;

export const WRITE_ACCESS_URL = `${ORIGIN}/settings/write`;

export function threadUrl(threadId: string) {
  return `${ORIGIN}/threads/${encodeURIComponent(threadId)}`;
}

export function runUrl(runId: string) {
  return `${ORIGIN}/flows/${encodeURIComponent(runId)}`;
}

export function mockupUrl(id: string, version?: number) {
  return `${ORIGIN}/mockups/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`;
}

export function reviewUrl(threadId: string, version: number) {
  return `${ORIGIN}/plans/${encodeURIComponent(threadId)}?version=${version}`;
}
