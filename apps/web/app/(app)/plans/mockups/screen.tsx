"use client";

import { Beside } from "@anvil/ui/beside";
import { useState } from "react";
import { Chapters } from "./chapters";
import { read, type Flow } from "./flow";
import { Glance } from "./glance";
import type { Look } from "./looks";
import { Rounds } from "./rounds";
import { StageDetails } from "./stage";
import { Timeline } from "./timeline";

const shapes = { rounds: Rounds, timeline: Timeline, chapters: Chapters };

export function Screen({ look, flow, now }: { look: Look; flow: Flow; now: number }) {
  const [picked, setPicked] = useState<string>();
  const reading = read(flow, now);
  const chosen = reading.stages.find(({ id }) => id === picked);
  const Shape = shapes[look];
  return (
    <div data-wide className="grid gap-6 *:min-w-0">
      <Glance reading={reading} />
      <Beside label="Details of the stage" open={Boolean(chosen)} openBeside={Boolean(chosen)} onClose={() => setPicked(undefined)} aside={chosen && <StageDetails stage={chosen} reading={reading} />}>
        <Shape reading={reading} chosen={chosen} onChoose={({ id }) => setPicked(id)} />
      </Beside>
    </div>
  );
}
