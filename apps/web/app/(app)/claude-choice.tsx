import { Choice } from "@anvil/ui/choice";
import { StatusBadge } from "@anvil/ui/status-badge";
import { CircleCheck, CircleX, Hourglass } from "lucide-react";
import { accountOf } from "@anvil/server/claude/account-of";
import type { ClaudeAccount } from "@anvil/server/claude/accounts";
import type { ClaudeState } from "@anvil/server/threads/types";
import { until } from "./threads/place";

export function ClaudeBadge({ account }: { account: Pick<ClaudeState, "state" | "until"> }) {
  if (account.state === "session_failed") return <StatusBadge icon={CircleX} tone="problem">Session failed</StatusBadge>;
  if (account.state === "out_of_limit") return <StatusBadge icon={Hourglass} tone="problem">Out of limit</StatusBadge>;
  return <StatusBadge icon={CircleCheck}>Connected</StatusBadge>;
}

const noteOf = ({ state, until: reset, is_default }: ClaudeAccount) => {
  if (state === "session_failed") return "Session failed";
  if (state === "out_of_limit" && reset) return `Out of limit until ${until(reset)}`;
  return is_default ? "Default" : undefined;
};

export const accountOptions = (accounts: ClaudeAccount[]) => accounts.map((account) => ({ value: account.id, label: account.name, note: noteOf(account) }));

type Props = { accounts: ClaudeAccount[]; project?: string; value: string | undefined; onChange: (id: string) => void; className?: string };

// Shows the account of the project until another one is chosen. With one account there is nothing to choose.
export function ClaudeChoice({ accounts, project, value, onChange, className }: Props) {
  if (accounts.length < 2) return null;
  return <Choice label="Claude account" value={value ?? accountOf(accounts, project)?.id} onChange={onChange} options={accountOptions(accounts)} className={className} />;
}
