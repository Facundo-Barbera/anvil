export const ORIGIN = "https://anvil.bixku.dev";

export const GITHUB_APP_URL = "https://github.com/apps/anvil-bixku/installations/new";

export const WRITE_ACCESS_URL = `${ORIGIN}/bots?tab=write`;

export function threadUrl(threadId: string) {
  return `${ORIGIN}/threads/${encodeURIComponent(threadId)}`;
}

export function reviewUrl(threadId: string, version: number) {
  return `${ORIGIN}/approvals/${encodeURIComponent(threadId)}?version=${version}`;
}
