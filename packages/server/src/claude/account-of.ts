import type { ClaudeAccount } from "./accounts";

// The account of a project, and the default one without a project. A person can have none.
export const accountOf = (accounts: ClaudeAccount[], project?: string) =>
  accounts.find(({ projects }) => project !== undefined && projects.includes(project)) ?? accounts.find(({ is_default }) => is_default);
