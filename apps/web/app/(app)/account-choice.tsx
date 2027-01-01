import { Choice } from "@anvil/ui/choice";
import { StatusBadge } from "@anvil/ui/status-badge";
import { CircleCheck, CircleX, Hourglass } from "lucide-react";
import { agentNames, type Agent } from "@anvil/protocol";
import { accountOf } from "@anvil/server/accounts/account-of";
import type { Account, Accounts } from "@anvil/server/accounts/accounts";
import type { AccountState } from "@anvil/server/threads/types";
import { until } from "./threads/place";

export function AccountBadge({ account }: { account: Pick<AccountState, "state" | "until"> }) {
  if (account.state === "session_failed") return <StatusBadge icon={CircleX} tone="problem">Session failed</StatusBadge>;
  if (account.state === "out_of_limit") return <StatusBadge icon={Hourglass} tone="problem">Out of limit</StatusBadge>;
  return <StatusBadge icon={CircleCheck}>Connected</StatusBadge>;
}

const noteOf = ({ state, until: reset, is_default }: Account) => {
  if (state === "session_failed") return "Session failed";
  if (state === "out_of_limit" && reset) return `Out of limit until ${until(reset)}`;
  return is_default ? "Default" : undefined;
};

export const accountOptions = (accounts: Account[]) => accounts.map((account) => ({ value: account.id, label: account.name, note: noteOf(account) }));

// What OpenCode can choose from. An account that had no turn yet has at least the free models.
export const offeredBy = ({ freeModels }: Accounts, account: { models?: Account["models"] } | undefined) => (account?.models?.length ? account.models : freeModels);

type Props = { agent: Agent; accounts: Account[]; project?: string; value: string | undefined; onChange: (id: string) => void; className?: string };

// Shows the account of the project until another one is chosen. With one account there is nothing to choose.
export function AccountChoice({ agent, accounts, project, value, onChange, className }: Props) {
  const own = accounts.filter((account) => account.agent === agent);
  if (own.length < 2) return null;
  return <Choice label={`${agentNames[agent]} account`} value={own.find(({ id }) => id === value)?.id ?? accountOf(accounts, agent, project)?.id} onChange={onChange} options={accountOptions(own)} className={className} />;
}
