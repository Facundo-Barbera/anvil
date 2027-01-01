import { listClaudeAccounts } from "@anvil/server/claude/accounts";
import { directory } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { NewThread } from "./new-thread";

export default async function Threads({ searchParams }: PageProps<"/threads">) {
  const { id } = await requireAccess("passkey");
  const [projects, accounts, { project }] = await Promise.all([directory.projects(), listClaudeAccounts(id), searchParams]);
  return <NewThread key={String(project)} projects={projects} accounts={accounts} asked={project === undefined ? undefined : String(project)} />;
}
