// The user pool that signs people in.
export const POOL = process.env.NEXT_PUBLIC_COGNITO_POOL;

// What lets a session go on, so who has no session has none of it.
export const RENEWAL_COOKIE = "__Host-anvil-renewal";

// The sign-in page shows the address in it again, because Cognito asks for a passkey only by the address of its person.
export const EMAIL_COOKIE = "anvil-email";
