import { CopyText } from "@anvil/ui/copy-text";
import { Item, ItemList } from "@anvil/ui/item-list";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Ban, Bot, CircleCheck, Clock } from "lucide-react";
import { delegationStatus, type Delegation } from "@/lib/delegation/delegations";
import { ActionDialog } from "../action-dialog";
import { When } from "../threads/when";
import { revokeApproval } from "./actions";

const badges = {
  active: <StatusBadge icon={CircleCheck}>Active</StatusBadge>,
  expired: <StatusBadge icon={Clock} tone="closed">Expired</StatusBadge>,
  revoked: <StatusBadge icon={Ban} tone="closed">Revoked</StatusBadge>,
};

function Ending({ item, status }: { item: Delegation; status: keyof typeof badges }) {
  const at = item.revoked_at ?? item.expires_at;
  if (!at) return "No end date";
  return (
    <>
      {{ active: "Ends", expired: "Ended", revoked: "Revoked" }[status]} <When at={at} show="day" />
    </>
  );
}

export function Approvals({ items }: { items: Delegation[] }) {
  return (
    <ItemList>
      {items.map((item) => {
        const status = delegationStatus(item);
        const subject = `${item.client_name} for ${item.project_name}`;
        return (
          <Item
            key={item.id}
            icon={Bot}
            title={subject}
            action={
              <>
                {badges[status]}
                {status === "active" && (
                  <ActionDialog
                    trigger="Revoke"
                    about={subject}
                    icon={<Ban aria-hidden />}
                    title="Stop this bot from approving?"
                    description={`${item.client_name} cannot approve plans for ${item.project_name} from its next call. Earlier approvals stay.`}
                    cancel="Keep it"
                    action={revokeApproval.bind(null, item.id)}
                  />
                )}
              </>
            }
          >
            <p className="text-sm text-muted-foreground">
              Since <When at={item.created_at} show="day" />. <Ending item={item} status={status} />
            </p>
            <p className="text-xs text-muted-foreground">
              Delegation <CopyText label="delegation" value={item.id} />
            </p>
          </Item>
        );
      })}
    </ItemList>
  );
}
