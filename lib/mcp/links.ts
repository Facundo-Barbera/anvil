export const ORIGIN = "https://anvil.bixku.dev";

export function threadUrl(threadId: string) {
  return `${ORIGIN}/threads/${encodeURIComponent(threadId)}`;
}

export function reviewUrl(threadId: string, version: number) {
  return `${threadUrl(threadId)}?plan=${version}`;
}
