import { Card, CardHeader, CardTitle } from "@anvil/ui/card";
import { Item, ItemList } from "@anvil/ui/item-list";
import { CircleCheck, FileText, Gavel, Pencil, Workflow } from "lucide-react";
import { WHOLE_PLAN, type PlanSection } from "@anvil/server/plans/outline";
import type { PlanDecision } from "@anvil/server/plans/threads";
import { botLabel } from "@anvil/server/tokens/bot-name";
import { When } from "../threads/when";

type Props = {
  decisions: PlanDecision[];
  versions: { version: number; createdByName: string; createdAt: string }[];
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

const wrote = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

// Who wrote each version, approved it or asked for changes, the newest first. One version alone is told above.
export function PlanDecisions({ decisions, versions, bot, shown }: Props) {
  if (!decisions.length && versions.length < 2) return null;
  const titleOf = (version: number, id: string) =>
    id === WHOLE_PLAN ? "Whole plan" : ((version === shown.version && shown.sections.find((section) => section.id === id)?.title) || id);
  const entries = [
    ...decisions.map((decision) => ({ at: decision.created_at, icon: iconOf(decision), title: said(decision, bot), decision })),
    ...versions.map(({ version, createdByName, createdAt }) => ({ at: createdAt, icon: FileText, title: `${wrote(createdByName)} wrote version ${version}`, decision: null })),
  ].sort((one, other) => Date.parse(other.at) - Date.parse(one.at));
  return (
    <Card aria-label="Versions and decisions">
      <CardHeader>
        <CardTitle>
          <Gavel aria-hidden />
          Versions and decisions
        </CardTitle>
      </CardHeader>
      <ItemList>
        {entries.map(({ at, icon, title, decision }) => (
          <Item key={`${at} ${title}`} icon={icon} title={title}>
            <p className="text-sm text-muted-foreground">
              <When at={at} />
            </p>
            {decision?.note && <p className="whitespace-pre-wrap wrap-anywhere">{decision.note}</p>}
            {/* The note of an approval already says its answers. */}
            {decision?.action === "request_changes" && decision.comments?.map(({ section_id, text }, index) => (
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
