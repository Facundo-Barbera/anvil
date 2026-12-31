import { CircleCheck, KeyRound, ScrollText, Send, Settings, UserRound } from "lucide-react";

export const sections = [
  { id: "general", href: "/settings", label: "General", icon: Settings },
  { id: "claude", href: "/settings/claude", label: "Claude accounts", icon: UserRound },
  { id: "tokens", href: "/settings/tokens", label: "Bots and tokens", icon: KeyRound },
  { id: "write", href: "/settings/write", label: "Projects and write access", icon: Send },
  { id: "approving", href: "/settings/approving", label: "Approving for you", icon: CircleCheck },
  { id: "audit", href: "/settings/audit", label: "Audit log", icon: ScrollText },
];
