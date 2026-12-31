import type { BotIdentity } from "@/lib/tokens/authenticate";
import { ToolError } from "./errors";

export const reaches = ({ projectIds }: BotIdentity, projectId: string | null) =>
  projectIds === null || (projectId !== null && projectIds.includes(projectId));

// For what changes more than the projects of a token.
export function needsEveryProject({ projectIds }: BotIdentity, what: string) {
  if (projectIds) throw new ToolError("out_of_scope", `Your token works only in its projects, which list_projects shows, so it cannot ${what}.`);
}
