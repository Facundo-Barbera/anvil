import type { Metadata } from "next";
import Link from "next/link";
import { requireAccess } from "@/lib/session";
import { serverClient } from "@/lib/supabase/server";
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

const day = (value: string) =>
  new Date(value).toLocaleDateString("en-GB", { dateStyle: "medium", timeZone: "UTC" });

function describe(token: Token | undefined, now: Date) {
  if (!token) return "No token yet";
  if (token.revoked_at) return `Token ending ${token.hint}: revoked ${day(token.revoked_at)}`;
  const expired = new Date(token.expires_at) <= now;
  return `Token ending ${token.hint}: ${expired ? "expired" : "active, expires"} ${day(token.expires_at)}`;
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
    <>
      <h1>Settings</h1>
      <Link href="/">Back</Link>

      <section className={styles.section}>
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
                <span>{describe(token, now)}</span>
                {token && (
                  <span className="soft">
                    {token.last_used_at ? `Last used ${day(token.last_used_at)}` : "Never used"}
                  </span>
                )}
                <TokenControls clientId={bot.id} active={active} />
              </li>
            );
          })}
        </ul>
        <AddForm action={addBot} label="Add bot">
          <label>
            Bot name
            <input name="name" maxLength={60} required />
          </label>
        </AddForm>
      </section>

      <section className={styles.section}>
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
          <label>
            Project name
            <input
              name="name"
              pattern="[a-z0-9][a-z0-9\-]{0,62}"
              title="Lowercase letters, digits and hyphens"
              required
            />
          </label>
          <label>
            Repository (optional)
            <input name="repository" placeholder="owner/name" />
          </label>
        </AddForm>
      </section>
    </>
  );
}
