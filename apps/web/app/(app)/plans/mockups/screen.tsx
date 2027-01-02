"use client";

import { Beside } from "@anvil/ui/beside";
import { useMemo, useState } from "react";
import { Chapters } from "./chapters";
import { read, type Flow, type Stage } from "./flow";
import { Glance } from "./glance";
import { Graph, OtherRounds } from "./graph";
import type { Look } from "./looks";
import { Loop } from "./loop";
import { Rounds } from "./rounds";
import { StageDetails } from "./stage";
import { Timeline } from "./timeline";

const shapes = { graph: Graph, loop: Loop, rounds: Rounds, timeline: Timeline, chapters: Chapters };

export function Screen({ look, flow, now }: { look: Look; flow: Flow; now: number }) {
  const [picked, setPicked] = useState<string>();
  const reading = useMemo(() => read(flow, now), [flow, now]);
  const chosen = reading.stages.find(({ id }) => id === picked);
  const Shape = shapes[look];
  const choose = (stage: Stage | undefined) => setPicked(stage?.id);
  // A graph comes first, as on the page of a flow.
  const isGraph = look === "graph" || look === "loop";
  return (
    <div data-wide className="grid gap-6 *:min-w-0">
      {!isGraph && <Glance reading={reading} />}
      <Beside label="Details of the stage" open={Boolean(chosen)} openBeside={Boolean(chosen)} onClose={() => setPicked(undefined)} aside={
          chosen && (
            <>
              <StageDetails stage={chosen} reading={reading} />
              {look === "graph" && <OtherRounds reading={reading} chosen={chosen} onChoose={choose} />}
            </>
          )
        }>
        <Shape reading={reading} chosen={chosen} onChoose={choose} />
      </Beside>
      {isGraph && <Glance reading={reading} />}
    </div>
  );
}
