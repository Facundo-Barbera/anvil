import { Layers, Server, Settings } from "lucide-react";
import type { ThreadSummary } from "@/lib/delegation/sources";

export const pages = [
  { href: "/plans", label: "Plans", icon: Layers },
  { href: "/machines", label: "Machines", icon: Server },
  { href: "/settings", label: "Settings", icon: Settings },
];

// A thread of a recipe belongs to its run, once there is a screen for runs.
export const addressOf = ({ id, runId }: ThreadSummary) =>
  runId && pages.some(({ href }) => href === "/flows") ? `/flows/${runId}` : `/threads/${id}`;
