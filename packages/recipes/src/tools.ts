import type { RepositoryChange, RepositoryChanged } from "@anvil/protocol";

// What a step gets, limited to the permissions its job declares.
export interface GitHub {
  read(path: string): Promise<unknown>;
  defaultBranch(): Promise<string>;
  // Only for the landings and events of anvil, because a script has no permission to read them.
  pullRequest(number: number): Promise<unknown>;
  change(change: RepositoryChange): Promise<RepositoryChanged>;
}
