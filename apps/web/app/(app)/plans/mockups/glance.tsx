import { Check, CircleDot, Columns2, OctagonX, TriangleAlert, Undo2, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { stepLook } from "../../flows/looks";
import { duration } from "../../threads/format";
import { names, reasonOf, type Group, type Reading } from "./flow";
import { isUrgent, tookOf } from "./stage";

const list = (words: string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : (words[0] ?? ""));

function Answer({ icon: Icon, question, strong, children }: { icon: LucideIcon; question: string; strong?: boolean; children: ReactNode }) {
  return (
    <div className={names("grid content-start gap-1 bg-card p-4", strong && "outline-2 -outline-offset-2 outline-foreground")}>
      <dt className="flex items-center gap-2 text-sm text-muted-foreground">
        <Icon aria-hidden className="size-4 shrink-0" />
        {question}
      </dt>
      <dd className="grid gap-1 wrap-anywhere">{children}</dd>
    </div>
  );
}

const More = ({ long, children }: { long?: boolean; children: ReactNode }) => <p className={names("text-sm text-muted-foreground", long ? "line-clamp-6" : "line-clamp-3")}>{children}</p>;

// The same things at the same time in several rounds are said once.
function together(groups: Group[]) {
  const named = Map.groupBy(groups, ({ branches }) => list(branches.map((branch) => branch[0]!.label)));
  return [...named].map(([names, { length }]) => ({ names, times: length }));
}

// The four questions of somebody who opens a long flow, answered before any step.
export function Glance({ reading }: { reading: Reading }) {
  const { flow, open, current, rounds, groups, stages, now, from } = reading;
  const round = rounds.at(-1)!.round;
  const sent = rounds.filter(({ back }) => back);
  const urgent = current.find(({ lead }) => isUrgent(lead));
  const going = current.filter((stage) => stage !== urgent);
  const done = stages.filter(({ lead }) => lead.state === "done").length;
  const parallel = together(groups.filter(({ branches }) => branches.every(([first]) => first!.start !== null)));
  const where = open ? list((urgent ? [urgent] : going).map(({ label }) => label)) || "Between two steps" : flow.state === "done" ? "Finished" : flow.state === "failed" ? `Ended at “${(flow.failure && flow.failure.step) || urgent?.label}”` : "Canceled";
  return (
    <dl className="grid gap-px overflow-clip rounded-lg bg-hairline shadow-raised sm:grid-cols-2 xl:grid-cols-4">
      <Answer icon={open ? CircleDot : flow.state === "done" ? Check : OctagonX} question="Where is it">
        <p className="font-strong">{where}</p>
        <More>
          Round {round}, {done} of {stages.length} stages done, {duration(now - from)}
        </More>
      </Answer>
      <Answer icon={urgent ? TriangleAlert : Check} question="Failed or waiting" strong={Boolean(urgent)}>
        {urgent ? (
          <>
            <p className="font-strong">{stepLook(urgent.lead).word}: {urgent.label}</p>
            <More long>{flow.failure ? flow.failure.reason : `For ${tookOf(urgent, now)}.${going.length ? "" : " Nothing else goes on until then."}`}</More>
          </>
        ) : (
          <>
            <p className="font-strong">Nothing needs you</p>
            {going.some(({ lead }) => lead.state === "waiting") && <More>It waits for GitHub by itself.</More>}
          </>
        )}
      </Answer>
      <Answer icon={Undo2} question="What went back">
        <p className="font-strong">{sent.length ? `${sent.length} ${sent.length === 1 ? "time" : "times"}` : "Nothing"}</p>
        {sent.length > 0 && <More>Last in round {sent.at(-1)!.round}, by “{sent.at(-1)!.back!.label}”: {reasonOf(sent.at(-1)!.back!)}</More>}
      </Answer>
      <Answer icon={Columns2} question="Ran in parallel">
        {parallel.length ? (
          parallel.map(({ names, times }) => (
            <p key={names} className="text-sm/5">
              <span className="font-strong">{names}</span>
              {times > 1 && <span className="text-muted-foreground">, {times} times</span>}
            </p>
          ))
        ) : (
          <p className="font-strong">Nothing</p>
        )}
      </Answer>
    </dl>
  );
}
