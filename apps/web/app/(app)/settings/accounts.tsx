import { agentNames, defaultChoice, readChoice, type Agent } from "@anvil/protocol";
import { Card, CardFooter, CardHeader, CardTitle } from "@anvil/ui/card";
import { CopyButton } from "@anvil/ui/copy-text";
import { DataTable } from "@anvil/ui/data-table";
import { EmptyState } from "@anvil/ui/empty-state";
import { Facts } from "@anvil/ui/facts";
import { Input } from "@anvil/ui/components/ui/input";
import { Field } from "@anvil/ui/field";
import { KeyRound, Pencil, Plus, Trash2, UserRound } from "lucide-react";
import { accountOf } from "@anvil/server/accounts/account-of";
import { loadAccounts, type Account } from "@anvil/server/accounts/accounts";
import { directory } from "@/lib/delegation/sources";
import { ActionDialog } from "../action-dialog";
import { AccountBadge, offeredBy } from "../account-choice";
import { until } from "../threads/place";
import { When } from "../threads/when";
import { addAccountOf, removeAccountOf, renameAccountOf, replaceTokenOf } from "./actions";
import { ProjectAccount } from "./project-account";
import { ProjectModel } from "./project-model";

const COMMAND = "claude setup-token";

// Signing in to Claude ends in the official program, so its token is made there and only pasted here.
function TokenSteps() {
  return (
    <>
      <ol className="grid list-decimal gap-2 pl-5 text-sm">
        <li>
          In a terminal of your computer, run
          <span className="mt-1 flex items-center justify-between gap-2 rounded-md bg-muted px-3 py-1.5">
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

// The console of OpenCode shows an API key once, when it is made.
function KeySteps() {
  return (
    <>
      <ol className="grid list-decimal gap-2 pl-5 text-sm">
        <li>
          Sign in at <span className="select-all">opencode.ai</span> with the OpenCode account you want to add.
        </li>
        <li>Create an API key there and copy it.</li>
      </ol>
      <Field label="API key" note="required">
        <Input type="password" name="token" autoComplete="off" spellCheck={false} required />
      </Field>
      <p className="text-sm text-muted-foreground">anvil stores it in AWS Secrets Manager and never shows it again.</p>
    </>
  );
}

// What an account signs in with, and where it stays valid after anvil forgot it.
const credentials = {
  claude: { word: "token", Steps: TokenSteps, lasts: "The token itself stays valid at Claude until you revoke it in the settings of that account." },
  opencode: { word: "API key", Steps: KeySteps, lasts: "The key itself stays valid at OpenCode until you delete it there." },
};

function NameField({ value }: { value?: string }) {
  return (
    <Field label="Name" note="required">
      <Input name="name" maxLength={60} defaultValue={value} placeholder="Work" autoComplete="off" required />
    </Field>
  );
}

function AddAccount({ agent, primary }: { agent: Agent; primary?: boolean }) {
  const { Steps } = credentials[agent];
  return (
    <ActionDialog trigger="Add account" primary={primary} icon={<Plus aria-hidden />} title={agent === "claude" ? "Add a Claude account" : "Add an OpenCode account"} action={addAccountOf.bind(null, agent)}>
      <NameField />
      <Steps />
    </ActionDialog>
  );
}

const usedBy = (projects: string[], isDefault: boolean) => {
  if (projects.length) return projects.join(", ");
  return isDefault ? "Threads without a project" : "No project yet. Choose it below";
};

// fallback is the account that its work uses after it is removed.
function AccountCard({ account, fallback, replaces }: { account: Account; fallback: string | undefined; replaces: boolean }) {
  const { id, agent, name, state, projects, is_default: isDefault } = account;
  const { word, Steps, lasts } = credentials[agent];
  const using = projects.length ? `${projects.join(", ")} and its` : "Its";
  return (
    <Card aria-label={name}>
      <CardHeader>
        <CardTitle>
          <UserRound aria-hidden />
          {name}
        </CardTitle>
        <AccountBadge account={account} />
      </CardHeader>
      {state === "session_failed" && (
        <p className="text-sm wrap-anywhere">
          {agentNames[agent]} refused its {word}, so its threads fail. Store a new one.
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
          { label: "Last used", value: account.last_used_at ? <When at={account.last_used_at} /> : `Never. The first thread checks its ${word}` },
        ]}
      />
      <CardFooter>
        {replaces && (
          <ActionDialog
            trigger={`New ${word}`}
            about={name}
            icon={<KeyRound aria-hidden />}
            primary={state === "session_failed"}
            title={`New ${word} for ${name}`}
            description="It replaces the stored one. Work that is running keeps the old one until its turn ends."
            confirm={`Store ${word}`}
            action={replaceTokenOf.bind(null, id)}
          >
            <Steps />
          </ActionDialog>
        )}
        <ActionDialog trigger="Rename" about={name} icon={<Pencil aria-hidden />} title={`Rename ${name}`} action={renameAccountOf.bind(null, id)}>
          <NameField value={name} />
        </ActionDialog>
        {!account.is_shared && (
          <ActionDialog
            trigger="Remove"
            about={name}
            icon={<Trash2 aria-hidden />}
            title={`Remove ${name}?`}
            description={`anvil deletes its ${word}. ${using} threads ${fallback ? `use ${fallback} from their next turn on` : "stop working until you add another account"}. ${lasts}`}
            cancel="Keep account"
            action={removeAccountOf.bind(null, id)}
          />
        )}
      </CardFooter>
    </Card>
  );
}

const empty = {
  claude: { title: "Add a Claude account", description: "Threads work with your own Claude account. Without one they stop before they start." },
  opencode: { title: "OpenCode works without an account", description: "It has free models for that. With the API key of an account it also has the models of that account." },
};

export async function Accounts({ agent, ownerId, replacesShared }: { agent: Agent; ownerId: string; replacesShared: boolean }) {
  const [all, projects] = await Promise.all([loadAccounts(ownerId), directory.projects()]);
  const accounts = all.accounts.filter((account) => account.agent === agent);
  const name = agentNames[agent];
  // The default one, and after that one the next that was added. OpenCode goes on without one.
  const fallbackOf = (removed: Account) => {
    const next = accounts.find(({ id, is_default }) => is_default && id !== removed.id);
    if (next) return next.name;
    if (accounts.length > 1) return "the next account";
    return agent === "opencode" ? "the free models" : undefined;
  };
  return (
    <>
      {accounts.length ? (
        <>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm text-muted-foreground">
            <p className="max-w-[72ch]">Threads of {name} work with the account of their project. A thread or a flow can also start with another one.</p>
            <AddAccount agent={agent} />
          </div>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {accounts.map((account) => (
              <AccountCard key={account.id} account={account} fallback={fallbackOf(account)} replaces={!account.is_shared || replacesShared} />
            ))}
          </div>
        </>
      ) : (
        <EmptyState {...empty[agent]}>
          <AddAccount agent={agent} primary />
        </EmptyState>
      )}
      {projects.length > 0 && (accounts.length > 0 || agent === "opencode") && (
        <section className="grid gap-3 pt-2">
          <h2>Projects</h2>
          <DataTable
            label={`${name} account, agent and model of each project`}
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
              { header: `${name} account`, cell: (project) => <ProjectAccount id={project.id} name={project.name} agent={agent} accounts={accounts} /> },
              {
                header: "Agent and model",
                cell: (project) => {
                  const saved = readChoice(project) ?? defaultChoice;
                  return (
                    <ProjectModel
                      id={project.id}
                      name={project.name}
                      saved={saved}
                      noCredits={accountOf(all.accounts, "claude", project.name)?.no_usage_credits}
                      offered={offeredBy(all, accountOf(all.accounts, "opencode", project.name))}
                    />
                  );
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
