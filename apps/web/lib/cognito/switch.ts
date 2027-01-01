// The user pool that signs people in. Without one it is still Supabase, and the move of the database to AWS sets it. Then
// everything that asks for it in an "if" goes away, with what it does otherwise, lib/supabase and lib/session-cookie.ts.
export const POOL = process.env.NEXT_PUBLIC_COGNITO_POOL;

// The sign-in page shows the address in it again, because Cognito asks for a passkey only by the address of its person.
export const EMAIL_COOKIE = "anvil-email";
