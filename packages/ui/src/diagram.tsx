"use client";

import { ChevronRight, TriangleAlert } from "lucide-react";
import { useEffect, useId, useRef, useState, type CSSProperties } from "react";
import { SideScroll } from "./side-scroll";

// What the variables of Mermaid mean in BiXKU. The drawing reads them, so light and dark need no second one.
const colors = {
  "var(--card)":
    "background mainBkg primaryColor actorBkg labelBoxBkgColor edgeLabelBackground stateBkg rowOdd erMarkerFill taskBkgColor activeTaskBkgColor critTextColor sequenceNumberColor compositeBackground pie1",
  "var(--card-hover)":
    "secondaryColor tertiaryColor clusterBkg noteBkgColor activationBkgColor rowEven altBackground doneTaskBkgColor sectionBkgColor compositeTitleBackground pie2",
  "var(--background)": "altSectionBkgColor",
  "var(--foreground)":
    "textColor titleColor nodeTextColor nodeBorder primaryTextColor secondaryTextColor tertiaryTextColor primaryBorderColor actorTextColor signalTextColor noteTextColor labelTextColor loopTextColor erRowOddTextColor erRowEvenTextColor erEdgeLabelColor flowchartEdgeLabelColor stateEdgeLabelColor classEdgeLabelColor transitionLabelColor taskTextColor taskTextDarkColor critBkgColor critBorderColor activeTaskBorderColor pieTitleTextColor pieLegendTextColor pieSectionTextColor",
  "var(--line)":
    "lineColor secondaryBorderColor tertiaryBorderColor actorBorder actorLineColor signalColor labelBoxBorderColor noteBorderColor activationBorderColor clusterBorder guideLineColor taskBorderColor doneTaskBorderColor pieStrokeColor pieOuterStrokeColor",
  "var(--border)": "gridColor",
  "1px": "strokeWidth",
  none: "dropShadow",
};
const theme = Object.fromEntries(
  Object.entries(colors).flatMap(([value, names]) => names.split(" ").map((name) => [`--mermaid-${name}`, value])),
) as CSSProperties;

// A flowchart turns to fit a phone. The days of a timeline only get closer, until their names cover each other.
const TIMELINE = 720;

type Drawing = { svg: string; width: number };

async function draw(id: string, source: string, box: HTMLElement): Promise<Drawing> {
  const [{ default: mermaid }, { default: purify }] = await Promise.all([import("mermaid"), import("dompurify"), document.fonts.ready]);
  const { svg, width } = await mermaid.render(id, source, {
    availableWidth: mermaid.detectType(source) === "gantt" ? Math.max(box.clientWidth, TIMELINE) : box.clientWidth,
    config: {
      securityLevel: "strict",
      theme: "neutral",
      themeVariables: { fontSize: "14px" },
      gantt: { axisFormat: "%b %-d" },
      fontFamily: getComputedStyle(box).fontFamily,
      // What the text of a diagram cannot change, so that all of them look like anvil.
      secure: ["securityLevel", "secure", "theme", "themeVariables", "themeCSS", "darkMode", "look", "fontFamily"],
    },
  });
  // A plan loads nothing from elsewhere and leads nowhere, whatever its text says.
  return { svg: purify.sanitize(svg, { USE_PROFILES: { svg: true }, FORBID_TAGS: ["a", "image", "foreignObject", "script"] }), width };
}

// Draws Mermaid in the browser. The library is loaded only by a page that has a diagram.
export function Diagram({ source }: { source: string }) {
  const id = `diagram-${useId().replace(/\W/g, "")}`;
  const box = useRef<HTMLElement>(null);
  const [drawing, setDrawing] = useState<Drawing | "refused">();

  useEffect(() => {
    const element = box.current!;
    let gone = false;
    // In a section that is folded there is no width to draw for. It is drawn when it opens.
    const shown = new ResizeObserver(() => {
      if (!element.clientWidth) return;
      shown.disconnect();
      draw(id, source, element).then(
        (drawn) => gone || setDrawing(drawn),
        () => gone || setDrawing("refused"),
      );
    });
    shown.observe(element);
    return () => {
      gone = true;
      shown.disconnect();
    };
  }, [id, source]);

  const refused = drawing === "refused";
  return (
    <figure ref={box} className="grid min-w-0 *:min-w-0" style={theme}>
      {drawing && !refused && (
        <SideScroll label="Diagram, scrolls sideways when it is wider than the screen">
          <div style={{ width: drawing.width }} dangerouslySetInnerHTML={{ __html: drawing.svg }} />
        </SideScroll>
      )}
      {!drawing && <p className="grid min-h-40 place-items-center rounded-lg bg-muted text-sm text-muted-foreground">Drawing the diagram</p>}
      {refused && (
        <p className="flex items-center gap-2 text-sm">
          <TriangleAlert aria-hidden className="size-4 shrink-0" />
          This diagram has a mistake and could not be drawn. This is its text.
        </p>
      )}
      <details open={refused} key={String(refused)} className="group/text text-sm">
        <summary className="flex min-h-8 list-none items-center gap-2 text-muted-foreground touch:min-h-11 [&::-webkit-details-marker]:hidden">
          <ChevronRight aria-hidden className="size-3.5 shrink-0 group-open/text:rotate-90" />
          Read the diagram as text
        </summary>
        <pre className="rounded-lg bg-muted p-4 text-sm/5 whitespace-pre-wrap wrap-anywhere">{source}</pre>
      </details>
    </figure>
  );
}
