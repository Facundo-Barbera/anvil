"use client";

import { Button } from "@anvil/ui/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@anvil/ui/components/ui/dialog";
import { Notice } from "@anvil/ui/notice";
import { useState, type FormEvent, type ReactNode } from "react";
import { signInWithPasskey } from "@/lib/passkeys";

export type ActionResult = { error?: string; token?: string };

type Props = {
  trigger: string;
  // Without these, a button opens it.
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  icon: ReactNode;
  about?: string;
  primary?: boolean;
  title: string;
  description?: string;
  confirm?: string;
  cancel?: string;
  passkey?: boolean;
  action: (form: FormData) => Promise<ActionResult>;
  children?: ReactNode;
};

export function ActionDialog({
  trigger,
  open: opened,
  onOpenChange,
  icon,
  about,
  primary,
  title,
  description,
  confirm = trigger,
  cancel = "Cancel",
  passkey,
  action,
  children,
}: Props) {
  const [own, setOwn] = useState(false);
  const open = opened ?? own;
  const setOpen = onOpenChange ?? setOwn;
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<ActionResult>({});

  function change(next: boolean) {
    if (pending) return;
    setOpen(next);
    setResult({});
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const until = form.get("until");
    if (until) form.set("until", new Date(`${until}T23:59:59.999`).toISOString());
    setPending(true);
    setResult({});
    try {
      const check = passkey ? await signInWithPasskey() : null;
      const next = check ? { error: check } : await action(form);
      setResult(next);
      if (!next.error && !next.token) setOpen(false);
    } catch {
      setResult({ error: "anvil could not be reached. Reload the page to see the current state." });
    }
    setPending(false);
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      {opened === undefined && (
        <DialogTrigger render={<Button variant={primary ? "default" : "secondary"} aria-label={about && `${trigger}: ${about}`} />}>
          {icon}
          {trigger}
        </DialogTrigger>
      )}
      {result.token ? (
        <DialogContent data-agent-hidden>
          <DialogTitle>Copy the token now</DialogTitle>
          <Notice kind="warning" title="anvil will not show this token again" />
          <code className="rounded-md bg-muted p-3 wrap-anywhere select-all">
            {result.token}
          </code>
          <DialogClose render={<Button className="justify-self-start" />}>
            I saved it
          </DialogClose>
        </DialogContent>
      ) : (
        <DialogContent data-agent-confirm={title}>
          <DialogTitle>{title}</DialogTitle>
          {description && <DialogDescription>{description}</DialogDescription>}
          <form onSubmit={submit} className="grid gap-4">
            {children}
            {result.error && <Notice kind="error" title={result.error} />}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" disabled={pending}>
                {icon}
                {pending ? "Waiting" : passkey ? "Confirm with passkey" : confirm}
              </Button>
              <DialogClose render={<Button variant="secondary" disabled={pending} />}>{cancel}</DialogClose>
            </div>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
