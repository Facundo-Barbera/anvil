export const UNKNOWN_PASSKEY = "anvil does not recognize that passkey. Use an email code to set up a new one.";
export const NOT_ANSWERING = "The sign-in service is not answering. Your passkey is fine. Try again in a moment.";

// The library gives this name to a failure of the network or of the service, and to an answer that did not come in time.
export const isNotAnswering = ({ name }: { name?: string }) => name === "AuthRetryableFetchError";

export function passkeyError(error: { name?: string; code?: string; message: string }) {
  if (isNotAnswering(error)) return NOT_ANSWERING;
  switch (error.code) {
    case "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED":
    case "webauthn_credential_exists":
      return "This password manager already holds a passkey for anvil. Sign in with that one.";
    case "ERROR_INVALID_DOMAIN":
    case "ERROR_INVALID_RP_ID":
      return "Passkeys only work at anvil.bixku.dev.";
    case "ERROR_CEREMONY_ABORTED":
    case "ERROR_PASSTHROUGH_SEE_CAUSE_PROPERTY":
      return "The passkey prompt was closed or timed out. Try again.";
    case "webauthn_challenge_expired":
      return "The passkey request expired. Try again.";
    case "webauthn_credential_not_found":
      return UNKNOWN_PASSKEY;
    case "passkey_disabled":
      return "Passkeys are turned off in Supabase.";
    default:
      return `The passkey did not work. ${error.message}`;
  }
}
