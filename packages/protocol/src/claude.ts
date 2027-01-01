// The secrets of the Claude accounts, except the default one, which is anvil/claude-token.
export const claudeAccountSecrets = "anvil/claude-accounts/";

// What `claude setup-token` prints. A terminal breaks it into lines, and they are copied with it.
export function readSetupToken(text: string | undefined) {
  const token = text?.replace(/\s+/g, "") ?? "";
  return /^sk-ant-oat[\w-]+$/.test(token) ? token : null;
}

// The keys of the OpenCode accounts.
export const openCodeAccountSecrets = "anvil/opencode-accounts/";

// An API key of OpenCode, as its console shows it. A token of Claude pasted here by mistake is none.
export function readOpenCodeKey(text: string | undefined) {
  const key = text?.trim() ?? "";
  return /^[\w.~+/=-]{16,500}$/.test(key) && !key.startsWith("sk-ant-") ? key : null;
}
