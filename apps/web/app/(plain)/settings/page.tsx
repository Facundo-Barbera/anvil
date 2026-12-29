import type { Metadata } from "next";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
import { Field } from "@/app/field";
import { Tag } from "@/app/tag";
import { Nav } from "@/app/(app)/threads/nav";
import review from "@/app/(app)/threads/review.module.css";
import { When } from "@/app/(app)/threads/when";
import { addBot, addProject } from "./actions";
import { AddForm } from "./add-form";
import styles from "./settings.module.css";
import { TokenControls } from "./token-controls";

export const metadata: Metadata = { title: "Settings - anvil" };

type Token = {
  hint: string;
  expires_at: string;
  revoked_at: string | null;
  last_used_at: string | null;
};

function TokenStatus({ token, now }: { token: Token | undefined; now: Date }) {
  if (!token) return <Tag icon="key" tone="closed">No token yet</Tag>;
  const expired = new Date(token.expires_at) <= now;
  return (
    <>
      {token.revoked_at ? (
        <Tag icon="stopped" tone="closed">Revoked</Tag>
      ) : expired ? (
        <Tag icon="queued" tone="problem">Expired</Tag>
      ) : (
        <Tag icon="check">Active</Tag>
      )}
      <span>
        Token ending {token.hint},{" "}
        {token.revoked_at ? "revoked" : expired ? "expired" : "expires"}{" "}
        <When at={token.revoked_at ?? token.expires_at} day />
      </span>
      <span className="soft">
        {token.last_used_at ? (
          <>
            Last used <When at={token.last_used_at} day />
          </>
        ) : (
          "Never used"
        )}
      </span>
    </>
  );
}

export default async function Settings() {
  await requireAccess("passkey");
  const supabase = await serverClient();
  const [bots, projects] = await Promise.all([
    supabase
      .from("clients")
      .select("id, name, client_tokens(hint, expires_at, revoked_at, last_used_at)")
      .order("name")
      .order("created_at", { referencedTable: "client_tokens", ascending: false })
      .limit(1, { referencedTable: "client_tokens" }),
    supabase.from("projects").select("id, name, repository").order("name"),
  ]);
  const failure = bots.error ?? projects.error;
  if (failure) throw new Error(`Loading settings failed: ${failure.code}`);
  const now = new Date();

  return (
    <div className={review.wide}>
      <Nav current="/settings" />
      <h1>Settings</h1>

      <section className={review.section}>
        <h2>Bots</h2>
        <p className="soft">
          Each bot has one token, valid for 90 days. Issuing one asks for your passkey and revokes the
          previous token.
        </p>
        <ul className={styles.list}>
          {bots.data?.map((bot) => {
            const token: Token | undefined = bot.client_tokens[0];
            const active = Boolean(token && !token.revoked_at && new Date(token.expires_at) > now);
            return (
              <li key={bot.id} className={styles.item}>
                <strong>{bot.name}</strong>
                <TokenStatus token={token} now={now} />
                <TokenControls clientId={bot.id} active={active} />
              </li>
            );
          })}
        </ul>
        <AddForm action={addBot} label="Add bot">
          <Field label="Bot name" need="required">
            <input name="name" maxLength={60} required />
          </Field>
        </AddForm>
      </section>

      <section className={review.section}>
        <h2>Projects</h2>
        <ul className={styles.list}>
          {projects.data?.map((project) => (
            <li key={project.id} className={styles.item}>
              <strong>{project.name}</strong>
              <span className="soft">{project.repository ?? "No repository"}</span>
            </li>
          ))}
        </ul>
        <AddForm action={addProject} label="Add project">
          <Field label="Project name" need="required" hint="Lowercase letters, digits and hyphens">
            <input
              name="name"
              pattern="[a-z0-9][a-z0-9\-]{0,62}"
              title="Lowercase letters, digits and hyphens"
              required
            />
          </Field>
          <Field label="Repository" need="optional" hint="owner/name">
            <input name="repository" />
          </Field>
        </AddForm>
      </section>
    </div>
  );
}
