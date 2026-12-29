export const IDENTITY = { "user.name": "anvil", "user.email": "anvil@mail.bixku.dev" };

export const COMMITTER = Object.entries(IDENTITY).flatMap(([key, value]) => ["-c", `${key}=${value}`]);

export const gitEnvironment = (token?: string) => ({
  LC_ALL: "C",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
  ...(token
    ? {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "http.extraHeader",
        GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString("base64")}`,
      }
    : {}),
});
