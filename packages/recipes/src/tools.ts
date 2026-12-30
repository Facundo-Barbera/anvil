import type { RepositoryChange, RepositoryChanged } from "@anvil/protocol";
import type { Recipe, Verbs } from "./engine.js";

export interface GitHub {
  read(path: string): Promise<unknown>;
  defaultBranch(): Promise<string>;
  change(change: RepositoryChange): Promise<RepositoryChanged>;
}

// What a step gets, limited to the permissions its job declares.
export type Tools = { github: GitHub };
export type Actions = Verbs<Tools>;

export const recipe = <Input>(definition: Recipe<Tools, Input>) => definition as unknown as Recipe<Tools>;
