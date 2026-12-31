import { RepositoryError, type Caller } from "@anvil/protocol";

export type Installation = { id: number; account: { login: string } | null };

const RELEASED = "Facundo-Barbera/anvil";

// Anyone can install the App. allowedAccounts names the accounts whose installations anvil uses.
export function authorization(installationOf: (repository: string) => Promise<Installation>, allowedAccounts: () => Promise<string[]>) {
  async function accountFilter() {
    const allowed = new Set((await allowedAccounts()).map((login) => login.trim().toLowerCase()));
    return ({ account }: Installation) => account !== null && allowed.has(account.login.toLowerCase());
  }

  // The only door to a token of a repository: it gives the installation that the token is made for.
  // A website from before callers had a name sends none. The next release refuses that.
  async function authorize(caller: Caller | undefined, repository: string, wants: "read" | "write"): Promise<Installation> {
    if (caller && "system" in caller && repository !== RELEASED) {
      throw new RepositoryError("access_not_allowed", `A release may not ${wants} ${repository}, only ${RELEASED}`);
    }
    // The account that GitHub names, because a repository that moved still answers to its old name.
    const installation = await installationOf(repository);
    if (!(await accountFilter())(installation)) {
      throw new RepositoryError(
        "account_not_allowed",
        `anvil does not use the GitHub account ${installation.account?.login ?? "of this installation"}: its owner has not allowed it`,
      );
    }
    return installation;
  }

  return { authorize, accountFilter };
}
