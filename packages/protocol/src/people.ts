// Where AWS keeps what belongs to one person. The first two are paths in Parameter Store, and the name of the variable
// follows them.
export const personSecrets = (userId: string) => `/anvil/people/${userId}/env/`;

export const projectSecrets = (userId: string, projectId: string) => `/anvil/people/${userId}/projects/${projectId}/env/`;

// The tokens of the person on GitHub, in Secrets Manager.
export const gitHubUserSecret = (userId: string) => `anvil/people/${userId}/github`;

// A shorter value is part of normal text, so anvil does not hide it.
export const shortestHidden = 6;
