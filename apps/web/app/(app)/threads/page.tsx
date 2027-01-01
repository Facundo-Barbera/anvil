import { loadAccounts } from "@anvil/server/accounts/accounts";
import { directory } from "@/lib/delegation/sources";
import { requireAccess } from "@/lib/session";
import { NewThread } from "./new-thread";

export default async function Threads({ searchParams }: PageProps<"/threads">) {
  const { id } = await requireAccess("passkey");
  const [projects, accounts, { project }] = await Promise.all([directory.projects(), loadAccounts(id), searchParams]);
  return <NewThread key={String(project)} projects={projects} accounts={accounts} asked={project === undefined ? undefined : String(project)} />;
}
