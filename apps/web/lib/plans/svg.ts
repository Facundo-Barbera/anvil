import tokens from "@anvil/ui/brand/tokens.json";
import { escapeHtml, round } from "./text";

export const labelSize = tokens.font.size.sm;
export const smallSize = tokens.font.size.xs;

export type Drawing = { svg: string; key: string; description: string[] };

export type Rect = { x: number; y: number; w: number; h: number };

export const rect = (area: Rect, style: string, radius = tokens.radius.control) =>
  `<rect x="${round(area.x)}" y="${round(area.y)}" width="${round(area.w)}" height="${round(area.h)}" rx="${radius}" class="${style}"/>`;

export const label = (value: string, x: number, y: number, style = "", anchor: "start" | "middle" | "end" = "start") =>
  `<text x="${round(x)}" y="${round(y)}" class="${style}" text-anchor="${anchor}">${escapeHtml(value)}</text>`;

export const canvas = (area: Rect, claim: string, describedBy: string, body: string) =>
  `<svg viewBox="${[area.x, area.y, area.w, area.h].map(round).join(" ")}" width="${round(area.w)}" height="${round(area.h)}" class="${area.w > 860 && area.w <= 1200 ? "fit" : ""}" role="img" aria-label="${escapeHtml(claim)}" aria-describedby="${describedBy}">${body}</svg>`;
