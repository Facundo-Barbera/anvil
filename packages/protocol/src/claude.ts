// The secrets of the Claude accounts, except the default one, which is anvil/claude-token.
export const claudeAccountSecrets = "anvil/claude-accounts/";

// What `claude setup-token` prints. A terminal breaks it into lines, and they are copied with it.
export function readSetupToken(text: string | undefined) {
  const token = text?.replace(/\s+/g, "") ?? "";
  return /^sk-ant-oat[\w-]+$/.test(token) ? token : null;
}
