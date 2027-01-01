import { isUnavailable, RepositoryError, type Caller, type Standing } from "@anvil/protocol";
import type { UserTokens } from "./user-tokens";

export type Installation = { id: number; account: { login: string } | null };

// The repository as GitHub knows it. Null when the App was asked and not the person.
type Reached = { id: number; name: string };

export type Authorized = Installation & { reached: Reached | null };

// What a token is limited to. By its number if GitHub said it, because its name can have changed since.
export const onlyOf = ({ reached }: Authorized, repository: string) =>
  reached ? { repository_ids: [reached.id] } : { repositories: [repository.split("/")[1]] };

type Answer = { status: number; headers: Headers; data: { id?: number; full_name?: string; message?: string; permissions?: { push?: boolean } } | null };

type Asked = Reached & { push: boolean };

const RELEASED = "Facundo-Barbera/anvil";
const [RELEASER] = RELEASED.split("/");
// A website from before its requests named a person served only the owner, with these accounts.
const EARLIER = ["Facundo-Barbera", "focaltec", "NuSkills-Inc", "ozom-ai"];

const REUSED_MS = 60_000;

// What GitHub said, by person and repository. It outlives the App, which is read again now and then.
const answers = new Map<string, { until: number; asked: Asked | null }>();

const same = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

const passes = ({ status, headers, data }: Pick<Answer, "status" | "headers"> & { data: { message?: string } | null }) =>
  isUnavailable({ status, headers, message: data?.message });

export const answered = (answer: Parameters<typeof passes>[0]) =>
  new RepositoryError(passes(answer) ? "unavailable" : "internal", `GitHub answered ${answer.status}: ${answer.data?.message ?? "no message"}`);

// The repositories that a caller reaches through the App alone: all of some accounts, or only one. Null for a person who
// signed in with GitHub, whose own token says it.
export function reachOf(caller: Caller | undefined): { accounts: string[]; only?: string } | null {
  if (!caller) return { accounts: EARLIER };
  if ("system" in caller) return { accounts: [RELEASER!], only: RELEASED };
  const { standing } = caller;
  if (!standing) throw new RepositoryError("access_not_allowed", "anvil does not know this person");
  if (standing.isTest) return { accounts: [RELEASER!], only: RELEASED };
  return standing.legacyAccounts.length ? { accounts: standing.legacyAccounts } : null;
}

export const isIn = (accounts: string[], { account }: Installation) => account !== null && accounts.some((login) => same(login, account.login));

export function authorization(
  installationOf: (repository: string) => Promise<Installation>,
  ask: (path: string, token: string) => Promise<Answer>,
  tokens: UserTokens,
) {
  // Only a clear no of GitHub is a loss. An outage or a limit throws something else, and changes nothing.
  async function askAs(person: string, repository: string, id: Standing["repositoryId"]): Promise<Asked | null> {
    const key = `${person} ${id ?? repository.toLowerCase()}`;
    const known = answers.get(key);
    if (known && known.until > Date.now()) return known.asked;
    // By its number, because its name can move to somebody else.
    const answer = await tokens.use(person, (token) => ask(id ? `/repositories/${id}` : `/repos/${repository}`, token));
    const { status, data } = answer;
    const isLost = (status === 404 || status === 403) && !passes(answer);
    if (!isLost && (status !== 200 || !data?.id || !data.full_name)) {
      throw answered(answer);
    }
    const asked = isLost ? null : { id: data!.id!, name: data!.full_name!, push: data!.permissions?.push === true };
    answers.set(key, { until: Date.now() + REUSED_MS, asked });
    return asked;
  }

  // The only door to a token of a repository: it gives the installation that the token is made for.
  return async function authorize(
    caller: Caller | undefined,
    repository: string,
    wants: "read" | "write",
  ): Promise<Authorized> {
    const reach = reachOf(caller);
    const person = caller && "person" in caller ? caller : null;
    const lost = () => new RepositoryError("access_lost", `${repository} is out of reach: GitHub no longer gives this person access to it`);
    if (person?.standing?.rehearsesLoss) throw lost();
    if (reach) {
      if (reach.only && !same(repository, reach.only)) {
        throw new RepositoryError("access_not_allowed", `This caller may not ${wants} ${repository}, only ${reach.only}`);
      }
      const installation = await installationOf(repository);
      if (isIn(reach.accounts, installation)) return { ...installation, reached: null };
      throw new RepositoryError("access_not_allowed", `anvil may not use the GitHub account ${installation.account?.login ?? "of this installation"} for this person`);
    }
    const asked = await askAs(person!.person, repository, person!.standing!.repositoryId);
    if (!asked) throw lost();
    if (wants === "write" && !asked.push) {
      throw new RepositoryError("access_not_allowed", `This person can read ${repository} on GitHub but not push to it`);
    }
    return { ...(await installationOf(asked.name)), reached: { id: asked.id, name: asked.name } };
  };
}
