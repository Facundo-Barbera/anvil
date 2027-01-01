import { DataTable } from "@anvil/ui/data-table";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Ban, CircleCheck, Clock } from "lucide-react";
import type { NamedToken } from "@anvil/server/tokens/named";
import { botLabel } from "@anvil/server/tokens/bot-name";
import type { TokenState } from "@anvil/server/tokens/state";
import { ActionDialog } from "../action-dialog";
import { When } from "../threads/when";
import { revokeNamedToken } from "./actions";

const badges: Record<TokenState, React.ReactNode> = {
  active: <StatusBadge icon={CircleCheck}>Active</StatusBadge>,
  expired: <StatusBadge icon={Clock} tone="problem">Expired</StatusBadge>,
  revoked: <StatusBadge icon={Ban} tone="closed">Revoked</StatusBadge>,
};

function State({ token: { id, name, bot, state, expires_at, revoked_at } }: { token: NamedToken }) {
  return (
    <div className="grid justify-items-start gap-2">
      {badges[state]}
      <span className="text-sm text-muted-foreground">
        {state === "active" && "Expires "}
        <When at={revoked_at ?? expires_at} show="day" />
      </span>
      {state === "active" && (
        <ActionDialog
          trigger="Revoke"
          about={`${name} of ${botLabel(bot)}`}
          icon={<Ban aria-hidden />}
          title="Revoke token?"
          description={`Whoever uses the token ${name} of ${botLabel(bot)} loses access from the next call. Its open threads keep running.`}
          cancel="Keep token"
          action={revokeNamedToken.bind(null, id)}
        />
      )}
    </div>
  );
}

export function NamedTokens({ tokens }: { tokens: NamedToken[] }) {
  return (
    <section className="grid gap-3 pt-2">
      <h2>Tokens issued by bots</h2>
      <p className="max-w-[72ch] text-sm text-muted-foreground">
        A bot with write access to a project can issue tokens for it with the issue_bot_token tool. One with write access to
        anvil can also issue them for other bots, in projects they can already use. They work only in the projects shown
        here.
      </p>
      {tokens.length > 0 && (
        <DataTable
          label="Tokens issued by bots"
          stacked
          rows={tokens}
          rowKey={({ id }) => id}
          columns={[
            {
              header: "Token",
              onSmall: "title",
              cell: ({ name, hint }) => (
                <>
                  <strong className="wrap-anywhere">{name}</strong>
                  <p className="text-sm text-muted-foreground">Ends in {hint}</p>
                </>
              ),
            },
            { header: "Bot", cell: ({ bot }) => (
              <span className="wrap-anywhere">
                {botLabel(bot)}
                <span className="block text-muted-foreground">{bot}</span>
              </span>
            ) },
            { header: "Issued by", cell: ({ issued_by }) => <span className="wrap-anywhere">{issued_by ? botLabel(issued_by) : "Unknown"}</span> },
            { header: "Projects", cell: ({ projects }) => <span className="wrap-anywhere">{projects.join(", ")}</span> },
            { header: "Created", cell: ({ created_at }) => <When at={created_at} show="day" /> },
            { header: "Last used", cell: ({ last_used_at }) => (last_used_at ? <When at={last_used_at} /> : "Never") },
            { header: "State", cell: (token) => <State token={token} /> },
          ]}
        />
      )}
    </section>
  );
}
