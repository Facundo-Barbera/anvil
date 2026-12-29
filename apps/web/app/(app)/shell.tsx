"use client";

import { AppShell } from "@anvil/ui/app-shell";
import { Button } from "@anvil/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@anvil/ui/dialog";
import { Bot, FileCheck, KeyRound, Layers, LogOut, MessagesSquare, Server } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { signOut } from "@/app/actions";

const pages = [
  { href: "/threads", label: "Threads", icon: MessagesSquare },
  { href: "/approvals", label: "Approvals", icon: FileCheck },
  { href: "/plans", label: "Plans", icon: Layers },
  { href: "/machines", label: "Machines", icon: Server },
  { href: "/bots", label: "Bots", icon: Bot },
];

function Account({ email }: { email?: string }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>
          <KeyRound aria-hidden />
          Account
        </Button>
      </DialogTrigger>
      <DialogContent title="Your account" description={`Signed in with your passkey${email ? ` as ${email}` : ""}.`}>
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link href="/passkey">
              <KeyRound aria-hidden />
              Manage passkeys
            </Link>
          </Button>
          <form action={signOut}>
            <Button type="submit">
              <LogOut aria-hidden />
              Sign out
            </Button>
          </form>
        </div>
      </DialogContent>
    </Dialog>
  );
}

type Props = { email?: string; waitingPlans: number; children: ReactNode };

export function Shell({ email, waitingPlans, children }: Props) {
  const pathname = usePathname();
  return (
    <AppShell
      link={Link}
      home="/threads"
      product="anvil"
      items={pages.map((page) => ({
        ...page,
        waiting: page.href === "/approvals" ? waitingPlans : undefined,
        active: pathname === page.href || pathname.startsWith(`${page.href}/`),
      }))}
      account={<Account email={email} />}
    >
      {children}
    </AppShell>
  );
}
