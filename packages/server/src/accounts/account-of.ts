import type { Agent } from "@anvil/protocol";
import type { Account } from "./accounts";

// The account that an agent uses in a project, and the default one without a project. A person can have none.
export const accountOf = (accounts: Account[], agent: Agent, project?: string) => {
  const own = accounts.filter((account) => account.agent === agent);
  return own.find(({ projects }) => project !== undefined && projects.includes(project)) ?? own.find(({ is_default }) => is_default);
};
