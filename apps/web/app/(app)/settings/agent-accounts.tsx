import { agentNames, defaultChoice, readChoice, type Agent } from "@anvil/protocol";
import { Card, CardFooter, CardHeader, CardTitle } from "@anvil/ui/card";
import { CopyButton } from "@anvil/ui/copy-text";
import { DataTable } from "@anvil/ui/data-table";
import { EmptyState } from "@anvil/ui/empty-state";
import { Facts } from "@anvil/ui/facts";
import { Field, Input } from "@anvil/ui/field";
import { KeyRound, Pencil, Plus, Trash2, UserRound } from "lucide-react";
import { accountOf } from "@/lib/claude/account-of";
import { agentsOf, type ClaudeAccount } from "@/lib/claude/accounts";
import { directory } from "@/lib/delegation/sources";
import { ActionDialog } from "../action-dialog";
import { offeredOn } from "../agent-choice";
import { ClaudeBadge } from "../claude-choice";
import { until } from "../threads/place";
import { When } from "../threads/when";
import { addAccount, removeAccount, renameAccount, replaceAccount } from "./actions";
import { ProjectAccount } from "./project-account";
import { ProjectAgent, ProjectAgentModel } from "./project-agent";
import { ProjectModel } from "./project-model";

// What an account of each agent is, in words.
const words = {
  claude: {
    one: "a Claude account",
    secret: "token",
    refused: "Claude refused its token, so its threads fail. Store a new token.",
    empty: { title: "Add a Claude account", description: "Threads work with your own Claude account. Without one they stop before they start." },
    removed: "The token itself stays valid at Claude until you revoke it in the settings of that account.",
    nothingLeft: "stop working until you add another account",
  },
  opencode: {
    one: "an OpenCode account",
    secret: "API key",
    refused: "OpenCode refused its key, so its threads fail. Store a new key.",
    empty: { title: "No OpenCode account yet", description: "OpenCode works without one, with its free models. Add the API key of an account to use the others." },
    removed: "The key itself stays valid at OpenCode until you delete it there.",
    nothingLeft: "use the free models from their next turn on, and one that chose a model of this account needs a free one chosen for it",
  },
} as const;

const COMMAND = "claude setup-token";

function KeyField() {
  return (
    <>
      <p className="text-sm">
        Sign in at{" "}
        <a href="https://opencode.ai/auth" target="_blank" rel="noreferrer" className="target">
          opencode.ai/auth
        </a>{" "}
        and create an API key there.
      </p>
      <Field label="API key" note="required">
        <Input type="password" name="token" autoComplete="off" spellCheck={false} required />
      </Field>
      <p className="text-sm text-muted-foreground">anvil stores it in AWS Secrets Manager and never shows it again.</p>
    </>
  );
}

// Signing in to Claude ends in the official program, so its token is made there and only pasted here.
function TokenSteps() {
  return (
    <>
      <ol className="grid list-decimal gap-2 pl-5 text-sm">
        <li>
          In a terminal of your computer, run
          <span className="mt-1 flex items-center justify-between gap-2 rounded-md bg-tint px-3 py-1.5">
            <code className="select-all">{COMMAND}</code>
            <CopyButton label="command" value={COMMAND} />
          </span>
        </li>
        <li>
          The browser opens. Check that it is signed in to the Claude account you want to add, and approve. If it shows another one, open the
          link of the terminal in a private window.
        </li>
        <li>Copy the token that the terminal prints. It starts with sk-ant-oat and lasts one year.</li>
      </ol>
      <Field label="Token" note="required">
        <Input type="password" name="token" autoComplete="off" spellCheck={false} required />
      </Field>
      <p className="text-sm text-muted-foreground">anvil stores it in AWS Secrets Manager and never shows it again.</p>
    </>
  );
}

function NameField({ value }: { value?: string }) {
  return (
    <Field label="Name" note="required">
      <Input name="name" maxLength={60} defaultValue={value} placeholder="Work" autoComplete="off" required />
    </Field>
  );
}

const SecretSteps = ({ agent }: { agent: Agent }) => (agent === "claude" ? <TokenSteps /> : <KeyField />);

function AddAccount({ agent, primary }: { agent: Agent; primary?: boolean }) {
  return (
    <ActionDialog trigger="Add account" primary={primary} icon={<Plus aria-hidden />} title={`Add ${words[agent].one}`} action={addAccount.bind(null, agent)}>
      <NameField />
      <SecretSteps agent={agent} />
    </ActionDialog>
  );
}

const usedBy = (projects: string[], isDefault: boolean) => {
  if (projects.length) return projects.join(", ");
  return isDefault ? "Threads without a project" : "No project yet. Choose it below";
};

// fallback is the account that its work uses after it is removed.
function AccountCard({ account, fallback, replaces }: { account: ClaudeAccount; fallback: string | undefined; replaces: boolean }) {
  const { id, agent, name, state, projects, is_default: isDefault } = account;
  const { secret, refused, removed, nothingLeft } = words[agent];
  const using = projects.length ? `${projects.join(", ")} and its` : "Its";
  return (
    <Card aria-label={name}>
      <CardHeader>
        <CardTitle>
          <UserRound aria-hidden />
          {name}
        </CardTitle>
        <ClaudeBadge account={account} />
      </CardHeader>
      {state === "session_failed" && (
        <p className="text-sm wrap-anywhere">
          {refused}
          {account.problem && <span className="block text-muted-foreground">{agentNames[agent]} said: {account.problem}</span>}
        </p>
      )}
      {state === "out_of_limit" && account.until && (
        <p className="text-sm">Until {until(account.until)} its threads wait, and then they start by themselves. Threads of other accounts go on.</p>
      )}
      <Facts
        items={[
          ...(isDefault ? [{ label: "Default", value: "Every project without another account" }] : []),
          { label: "Projects", value: usedBy(projects, isDefault) },
          { label: "Last used", value: account.last_used_at ? <When at={account.last_used_at} /> : "Never. The first thread checks it" },
        ]}
      />
      <CardFooter>
        {replaces && (
          <ActionDialog
            trigger={`New ${secret}`}
            about={name}
            icon={<KeyRound aria-hidden />}
            primary={state === "session_failed"}
            title={`New ${secret} for ${name}`}
            description="It replaces the stored one. Work that is running keeps the old one until its turn ends."
            confirm={`Store ${secret}`}
            action={replaceAccount.bind(null, id)}
          >
            <SecretSteps agent={agent} />
          </ActionDialog>
        )}
        <ActionDialog trigger="Rename" about={name} icon={<Pencil aria-hidden />} title={`Rename ${name}`} action={renameAccount.bind(null, id)}>
          <NameField value={name} />
        </ActionDialog>
        {!account.is_shared && (
          <ActionDialog
            trigger="Remove"
            about={name}
            icon={<Trash2 aria-hidden />}
            title={`Remove ${name}?`}
            description={`anvil deletes its ${secret}. ${using} threads ${fallback ? `use ${fallback} from their next turn on` : nothingLeft}. ${removed}`}
            cancel="Keep account"
            action={removeAccount.bind(null, id)}
          />
        )}
      </CardFooter>
    </Card>
  );
}

export async function AgentAccounts({ agent, ownerId, replacesShared }: { agent: Agent; ownerId: string; replacesShared: boolean }) {
  const [{ accounts: all, offered }, projects] = await Promise.all([agentsOf(ownerId), directory.projects()]);
  const accounts = all[agent];
  const name = agentNames[agent];
  const empty = !accounts.length && (
    <EmptyState title={words[agent].empty.title} description={words[agent].empty.description}>
      <AddAccount agent={agent} primary />
    </EmptyState>
  );
  // Claude does nothing without an account, so there is nothing to choose yet.
  if (empty && agent === "claude") return empty;
  // The default one, and after that one the next that was added.
  const fallbackOf = (removed: ClaudeAccount) => (accounts.find(({ id, is_default }) => is_default && id !== removed.id) ?? (accounts.length > 1 ? { name: "the next account" } : undefined))?.name;
  return (
    <>
      {empty || (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-muted-foreground">
            <p className="max-w-[72ch]">Threads work with the {name} account of their project. A thread or a flow can also start with another one.</p>
            <AddAccount agent={agent} />
          </div>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {accounts.map((account) => (
              <AccountCard key={account.id} account={account} fallback={fallbackOf(account)} replaces={!account.is_shared || replacesShared} />
            ))}
          </div>
        </>
      )}
      {projects.length > 0 && (
        <section className="grid gap-3 pt-2">
          <h2>Projects</h2>
          <DataTable
            label={`Agent, ${name} account and model of each project`}
            stacked
            rows={projects}
            rowKey={({ id }) => id}
            columns={[
              {
                header: "Project",
                onSmall: "title",
                cell: ({ name, repository }) => (
                  <>
                    <strong>{name}</strong>
                    <p className="text-sm text-muted-foreground">{repository ?? "No repository"}</p>
                  </>
                ),
              },
              { header: "Agent", cell: (project) => <ProjectAgent id={project.id} name={project.name} saved={project.agent} /> },
              { header: `${name} account`, cell: ({ id, name }) => (accounts.length ? <ProjectAccount id={id} name={name} agent={agent} accounts={accounts} /> : "None, free models only") },
              {
                header: "Model",
                cell: (project) => {
                  const account = accountOf(accounts, project.name);
                  if (project.agent !== agent) return <span className="text-muted-foreground">Works with {agentNames[project.agent]}</span>;
                  if (agent === "claude") return <ProjectModel id={project.id} name={project.name} saved={readChoice(project) ?? defaultChoice} noCredits={account?.no_usage_credits} />;
                  return <ProjectAgentModel id={project.id} name={project.name} saved={project.agent_model} models={offeredOn(offered, account)} />;
                },
              },
            ]}
          />
          <p className="text-sm text-muted-foreground">A change of account counts from the next turn of its threads, and work that is running ends with the account it began with. A change of agent or model is for new threads and flows.</p>
        </section>
      )}
    </>
  );
}
