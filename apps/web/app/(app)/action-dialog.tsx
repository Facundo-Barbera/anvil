"use client";

import { Button } from "@anvil/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTrigger } from "@anvil/ui/dialog";
import { Notice } from "@anvil/ui/notice";
import { useState, type FormEvent, type ReactNode } from "react";
import { passkeyError } from "@/lib/passkey-error";
import { browserClient } from "@/lib/supabase/browser";

export type ActionResult = { error?: string; token?: string };

type Props = {
  trigger: string;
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
  const [open, setOpen] = useState(false);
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
      const check = passkey ? await browserClient().auth.signInWithPasskey() : null;
      const next = check?.error ? { error: passkeyError(check.error) } : await action(form);
      setResult(next);
      if (!next.error && !next.token) setOpen(false);
    } catch {
      setResult({ error: "anvil could not be reached. Reload the page to see the current state." });
    }
    setPending(false);
  }

  return (
    <Dialog open={open} onOpenChange={change}>
      <DialogTrigger asChild>
        <Button variant={primary ? "default" : "outline"} aria-label={about && `${trigger}: ${about}`}>
          {icon}
          {trigger}
        </Button>
      </DialogTrigger>
      {result.token ? (
        <DialogContent title="Copy the token now">
          <Notice kind="warning" title="anvil will not show this token again" />
          <code className="rounded-md border border-dashed border-input bg-background p-3 wrap-anywhere select-all">
            {result.token}
          </code>
          <DialogClose asChild>
            <Button variant="default" className="justify-self-start">
              I saved it
            </Button>
          </DialogClose>
        </DialogContent>
      ) : (
        <DialogContent title={title} description={description}>
          <form onSubmit={submit} className="grid gap-4">
            {children}
            {result.error && <Notice kind="error" title={result.error} />}
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="default" disabled={pending}>
                {icon}
                {pending ? "Waiting" : passkey ? "Confirm with passkey" : confirm}
              </Button>
              <DialogClose asChild>
                <Button disabled={pending}>{cancel}</Button>
              </DialogClose>
            </div>
          </form>
        </DialogContent>
      )}
    </Dialog>
  );
}
