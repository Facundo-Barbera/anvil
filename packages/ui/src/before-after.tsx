"use client";

import { Check, Columns2, History, SlidersHorizontal } from "lucide-react";
import { useState, type ReactNode } from "react";
import { StatusBadge } from "./status-badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "./tabs";

const frame = "border border-input [&>*]:block [&>*]:h-auto [&>*]:w-full";

export function BeforeAfter({ before, after }: { before: ReactNode; after: ReactNode }) {
  const [cut, setCut] = useState(50);
  return (
    <Tabs defaultValue="side">
      <TabsList aria-label="Compare pictures">
        <TabsTrigger value="side">
          <Columns2 aria-hidden />
          Side by side
        </TabsTrigger>
        <TabsTrigger value="slide">
          <SlidersHorizontal aria-hidden />
          Slide
        </TabsTrigger>
      </TabsList>
      <TabsContent value="side" className="grid items-start gap-4 md:grid-cols-2">
        <figure className="grid gap-2">
          <figcaption>
            <StatusBadge icon={History} tone="closed">
              Before
            </StatusBadge>
          </figcaption>
          <div className={frame}>{before}</div>
        </figure>
        <figure className="grid gap-2">
          <figcaption>
            <StatusBadge icon={Check}>After</StatusBadge>
          </figcaption>
          <div className={frame}>{after}</div>
        </figure>
      </TabsContent>
      <TabsContent value="slide" className="grid max-w-180 gap-2">
        <div className={`relative ${frame}`}>
          <div className="[&>*]:block [&>*]:h-auto [&>*]:w-full">{after}</div>
          <div
            className="absolute inset-0 [&>*]:block [&>*]:h-auto [&>*]:w-full"
            style={{ clipPath: `inset(0 ${100 - cut}% 0 0)` }}
          >
            {before}
          </div>
          <div
            className="absolute inset-y-0 w-1! -translate-x-1/2 border-x border-background bg-foreground"
            style={{ left: `${cut}%` }}
          />
        </div>
        <label className="grid gap-1">
          Before is on the left of the line, after is on the right
          <input
            type="range"
            min={0}
            max={100}
            value={cut}
            onChange={(event) => setCut(event.target.valueAsNumber)}
            className="accent-foreground max-md:min-h-11"
          />
        </label>
      </TabsContent>
    </Tabs>
  );
}
