import type { RepositoryChange, RepositoryChanged } from "@anvil/protocol";

// What a step gets, limited to the permissions its job declares.
export interface GitHub {
  read(path: string): Promise<unknown>;
  defaultBranch(): Promise<string>;
  change(change: RepositoryChange): Promise<RepositoryChanged>;
}
