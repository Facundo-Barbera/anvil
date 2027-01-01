import { CopyText } from "@anvil/ui/copy-text";
import { Item, ItemList } from "@anvil/ui/item-list";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Ban, Bot, CircleCheck, Clock } from "lucide-react";
import { delegationStatus, type Delegation } from "@/lib/delegation/delegations";
import { botLabel } from "@anvil/server/tokens/bot-name";
import { ActionButton } from "../action-button";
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
        const subject = `${botLabel(item.client_name)} for ${item.project_name}`;
        return (
          <Item
            key={item.id}
            icon={Bot}
            title={subject}
            action={
              <>
                {badges[status]}
                {status === "active" && (
                  <ActionButton
                    label="Revoke"
                    about={subject}
                    icon={<Ban aria-hidden />}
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
