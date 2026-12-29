"use client";

import { AppShell } from "@anvil/ui/app-shell";
import { Button } from "@anvil/ui/button";
import { Dialog, DialogContent, DialogTrigger } from "@anvil/ui/dialog";
import { Bot, FileCheck, KeyRound, Layers, LogOut, MessagesSquare, Server } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { signOut } from "@/app/actions";
import type { ThreadSummary } from "@/lib/delegation/sources";
import { lookOf } from "./threads/state-label";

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

const RECENT = 15;

const projectOf = ({ projectName }: ThreadSummary) => projectName ?? "No project";

type Props = { email?: string; waitingPlans: number; threads: ThreadSummary[]; children: ReactNode };

export function Shell({ email, waitingPlans, threads, children }: Props) {
  const pathname = usePathname();
  const recent = threads.slice(0, RECENT);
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
      groups={[...new Set(recent.map(projectOf))].map((name) => ({
        name,
        items: recent
          .filter((thread) => projectOf(thread) === name)
          .map((thread) => {
            const { icon, word } = lookOf(thread);
            const href = `/threads/${thread.id}`;
            return { href, label: thread.title, icon, status: word, active: pathname === href };
          }),
      }))}
      account={<Account email={email} />}
    >
      {children}
    </AppShell>
  );
}
