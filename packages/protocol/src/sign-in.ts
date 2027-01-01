// The ways to sign in. The user pool of Cognito has one client with each of these names, so a token says by its client how
// its session began: with a code from an email, with a passkey, or by the server itself, for GitHub and for test people.
export const signInMethods = ["code", "passkey", "server"] as const;
export type SignInMethod = (typeof signInMethods)[number];

// "yes" while a person has a passkey. Cognito sends an email to who asks for a passkey and has none, so it is not asked then.
export const passkeyAttribute = "passkey";
