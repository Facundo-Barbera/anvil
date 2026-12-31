import { Layers, Server, Settings, Workflow } from "lucide-react";
import type { ThreadSummary } from "@/lib/delegation/sources";

export const pages = [
  { href: "/flows", label: "Flows", icon: Workflow },
  { href: "/plans", label: "Plans", icon: Layers },
  { href: "/machines", label: "Machines", icon: Server },
  { href: "/settings", label: "Settings", icon: Settings },
];

// A thread of a recipe belongs to its run.
export const addressOf = ({ id, runId }: ThreadSummary) => (runId ? `/flows/${runId}` : `/threads/${id}`);
