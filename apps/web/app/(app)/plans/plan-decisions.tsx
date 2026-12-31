import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { Item, ItemList } from "@anvil/ui/item-list";
import { CircleCheck, Gavel, Pencil, Workflow } from "lucide-react";
import { WHOLE_PLAN, type PlanSection } from "@/lib/plans/outline";
import type { PlanDecision } from "@/lib/plans/threads";
import { botLabel } from "@/lib/tokens/bot-name";
import { When } from "../threads/when";

type Props = {
  decisions: PlanDecision[];
  // The bot that launched the thread, the only one that can decide.
  bot: string | null;
  // The parts of the version on the page, which name what its comments are about.
  shown: { version: number; sections: PlanSection[] };
};

function said({ action, actor_kind, version, handed_over }: PlanDecision, bot: string | null) {
  const byBot = actor_kind === "bot";
  const who = byBot ? (bot ? botLabel(bot) : "A bot") : "You";
  const what = action === "request_changes" ? `asked for changes in version ${version}` : `approved version ${version}${handed_over ? ", to run as a flow" : ""}`;
  return `${who} ${what}${byBot ? ", on your behalf" : ""}`;
}

const iconOf = ({ action, handed_over }: PlanDecision) => (action === "request_changes" ? Pencil : handed_over ? Workflow : CircleCheck);

// Who approved each version or asked for changes, the newest first.
export function PlanDecisions({ decisions, bot, shown }: Props) {
  if (!decisions.length) return null;
  const titleOf = (version: number, id: string) =>
    id === WHOLE_PLAN ? "Whole plan" : ((version === shown.version && shown.sections.find((section) => section.id === id)?.title) || id);
  return (
    <Card aria-label="Decisions">
      <CardHeader>
        <CardTitle>
          <Gavel aria-hidden />
          Decisions
        </CardTitle>
      </CardHeader>
      <ItemList>
        {decisions.map((decision) => (
          <Item key={decision.created_at} icon={iconOf(decision)} title={said(decision, bot)}>
            <p className="text-sm text-muted-foreground">
              <When at={decision.created_at} />
            </p>
            {decision.note && <p className="whitespace-pre-wrap wrap-anywhere">{decision.note}</p>}
            {decision.comments?.map(({ section_id, text }, index) => (
              <p key={index} className="whitespace-pre-wrap wrap-anywhere">
                {titleOf(decision.version, section_id)}: {text}
              </p>
            ))}
          </Item>
        ))}
      </ItemList>
    </Card>
  );
}
