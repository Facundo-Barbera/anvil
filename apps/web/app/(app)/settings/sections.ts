import { serverPages } from "@anvil/protocol";
import { CircleCheck, KeyRound, LockKeyhole, ScrollText, Send, Server, Settings, SquareTerminal, UserRound } from "lucide-react";

export const sections = [
  { id: "general", href: "/settings", label: "General", icon: Settings },
  { id: "claude", href: "/settings/claude", label: "Claude accounts", icon: UserRound },
  { id: "opencode", href: "/settings/opencode", label: "OpenCode accounts", icon: SquareTerminal },
  { id: "secrets", href: "/settings/secrets", label: "Secrets", icon: LockKeyhole },
  { id: "tokens", href: "/settings/tokens", label: "Bots and tokens", icon: KeyRound },
  { id: "write", href: "/settings/write", label: "Projects and write access", icon: Send },
  { id: "servers", href: serverPages.settings, label: "Dev servers", icon: Server },
  { id: "approving", href: "/settings/approving", label: "Approving for you", icon: CircleCheck },
  { id: "audit", href: "/settings/audit", label: "Audit log", icon: ScrollText },
];
