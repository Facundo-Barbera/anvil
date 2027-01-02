import { Card, CardFooter, CardHeader, CardTitle } from "@anvil/ui/card";
import { Disclosure } from "@anvil/ui/disclosure";
import { Facts } from "@anvil/ui/facts";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Meter } from "@anvil/ui/meter";
import { StatusBadge } from "@anvil/ui/status-badge";
import { Ban, Bot as BotIcon, CircleCheck, CircleX, Clock, KeyRound, Trash2, TriangleAlert, Webhook as WebhookIcon } from "lucide-react";
import Link from "next/link";
import type { Bot } from "@/lib/tokens/bots";
import { botLabel } from "@anvil/server/tokens/bot-name";
import { ActionDialog } from "../action-dialog";
import { When } from "../threads/when";
import { issueToken, removeWebhook, revokeToken } from "./actions";

const TOKEN_DAYS = 90;
const SOON = 7;

const days = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;

function TokenBadge({ token, issued }: Pick<Bot, "token"> & { issued: number }) {
  if (!token && issued) return <StatusBadge icon={KeyRound} tone="closed">Only project tokens</StatusBadge>;
  if (!token) return <StatusBadge icon={KeyRound} tone="closed">No token yet</StatusBadge>;
  if (token.state === "revoked") return <StatusBadge icon={Ban} tone="closed">Revoked</StatusBadge>;
  if (token.state === "expired") return <StatusBadge icon={Clock} tone="problem">Expired</StatusBadge>;
  if (token.daysLeft <= SOON) {
    return <StatusBadge icon={TriangleAlert} tone="problem">Expires in {days(token.daysLeft)}</StatusBadge>;
  }
  return <StatusBadge icon={CircleCheck}>Active</StatusBadge>;
}

const events: Record<string, string> = {
  "plan.ready": "A plan is ready for the bot",
  "approval.needed": "A plan is waiting for you",
  "thread.finished": "The thread is done",
  "thread.failed": "The thread failed",
  "thread.canceled": "The thread was canceled",
  "thread.stalled": "The thread stands still",
  "thread.recovered": "The thread does not stand still any more",
  "input.needed": "A flow asks something",
  "recipe.finished": "A flow is done",
  "recipe.failed": "A flow failed",
  "recipe.stalled": "The flow stands still",
  "recipe.recovered": "The flow does not stand still any more",
};

function Webhooks({ bot: { id, name: handle, webhooks } }: { bot: Bot }) {
  const name = botLabel(handle);
  const failed = webhooks.reduce((sum, { undelivered }) => sum + undelivered.length, 0);
  return (
    <Disclosure
      title="Webhooks"
      badge={
        !webhooks.length ? (
          <StatusBadge icon={Ban} tone="closed">Not set up</StatusBadge>
        ) : failed ? (
          <StatusBadge icon={TriangleAlert} tone="problem">{failed} not delivered</StatusBadge>
        ) : (
          <StatusBadge icon={CircleCheck}>{webhooks.length} set up</StatusBadge>
        )
      }
    >
      {!webhooks.length && (
        <p className="text-sm text-muted-foreground">
          anvil cannot wake this bot when a thread needs it. The bot can register its address
          with the register_webhook tool.
        </p>
      )}
      <ItemList>
        {webhooks.map((webhook) => (
          <Item
            key={webhook.id}
            icon={WebhookIcon}
            title={webhook.name ?? webhook.url}
            action={
              <ActionDialog
                trigger="Remove"
                about={`webhook ${webhook.name ?? webhook.url} of ${name}`}
                icon={<Trash2 aria-hidden />}
                title="Remove webhook?"
                description={`anvil stops telling ${name} about its threads at ${webhook.url} until the bot registers that address again.`}
                cancel="Keep webhook"
                action={removeWebhook.bind(null, id, webhook.id)}
              />
            }
          >
            {webhook.name && <p className="text-sm text-muted-foreground">{webhook.url}</p>}
            <p className="text-sm text-muted-foreground">
              {webhook.has_auth_header ? "Sent with an Authorization header" : "Sent without an Authorization header"}. Set{" "}
              <When at={webhook.updated_at} />.
            </p>
            {webhook.undelivered.length > 0 && (
              <ItemList>
                {webhook.undelivered.map((event) => (
                  <Item key={event.id} icon={CircleX} title={events[event.type] ?? event.type}>
                    {event.thread_id ? (
                      <Link href={`/threads/${encodeURIComponent(event.thread_id)}`} className="target">Open thread</Link>
                    ) : (
                      <Link href={`/flows/${encodeURIComponent(event.recipe_run_id ?? "")}`} className="target">Open flow</Link>
                    )}
                    <p className="text-sm text-muted-foreground">
                      <When at={event.occurred_at} />, not delivered after {event.attempts}{" "}
                      {event.attempts === 1 ? "try" : "tries"}
                    </p>
                  </Item>
                ))}
              </ItemList>
            )}
          </Item>
        ))}
      </ItemList>
    </Disclosure>
  );
}

// issued is how many tokens that bots issued for it work now.
export function BotCard({ bot, issued }: { bot: Bot; issued: number }) {
  const { token } = bot;
  const active = token?.state === "active";
  const name = botLabel(bot.name);
  return (
    <Card>
      <CardHeader>
        <CardTitle>
          <BotIcon aria-hidden />
          {name}
        </CardTitle>
        <TokenBadge token={token} issued={issued} />
      </CardHeader>
      <Facts
        items={[
          { label: "Handle", value: bot.name },
          ...(token
            ? [
                { label: "Token", value: `Ends in ${token.hint}` },
                {
                  label: token.state === "active" ? "Expires" : token.state === "expired" ? "Expired" : "Revoked",
                  value: <When at={token.revoked_at ?? token.expires_at} show="day" />,
                },
                { label: "Last used", value: token.last_used_at ? <When at={token.last_used_at} /> : "Never" },
              ]
            : []),
          ...(issued ? [{ label: "Project tokens", value: `${issued} active` }] : []),
          { label: "Threads", value: `${bot.openThreads} open` },
        ]}
      />
      {active && (
        <Meter
          label={`Token of ${name}`}
          valueText={`${token.daysLeft} of ${TOKEN_DAYS} days left`}
          value={token.daysLeft}
          max={TOKEN_DAYS}
          dots={30}
          legend={`${days(token.daysLeft)} left, one dot is 3 days`}
        />
      )}
      <CardFooter>
        <ActionDialog
          trigger={active ? "Replace token" : "Issue token"}
          about={name}
          icon={<KeyRound aria-hidden />}
          primary={active ? token.daysLeft <= SOON : !issued}
          title={active ? "Replace token" : "Issue token"}
          description={`${active ? `The current token of ${name} stops working at once. ` : ""}The new token lasts ${TOKEN_DAYS} days. You see it one time.`}
          passkey
          action={issueToken.bind(null, bot.id)}
        />
        {active && (
          <ActionDialog
            trigger="Revoke token"
            about={name}
            icon={<Ban aria-hidden />}
            title="Revoke token?"
            description={`${name} loses access from its next call. Its open threads keep running.`}
            cancel="Keep token"
            action={revokeToken.bind(null, bot.id)}
          />
        )}
      </CardFooter>
      <Webhooks bot={bot} />
    </Card>
  );
}
