import { Layers, LayoutTemplate, Server, Settings, Workflow } from "lucide-react";
import type { ThreadSummary } from "@/lib/delegation/sources";

export const pages = [
  { href: "/flows", label: "Flows", icon: Workflow },
  { href: "/plans", label: "Plans", icon: Layers },
  { href: "/mockups", label: "Mockups", icon: LayoutTemplate },
  { href: "/machines", label: "Machines", icon: Server },
  { href: "/settings", label: "Settings", icon: Settings },
];

// A thread of a recipe belongs to its run, and one that never worked is only its plan.
export const addressOf = ({ id, runId, place }: ThreadSummary) => (runId ? `/flows/${runId}` : place === "plan" ? `/plans/${id}` : `/threads/${id}`);
