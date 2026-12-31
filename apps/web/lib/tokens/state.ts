export type TokenDates = { expires_at: string; revoked_at: string | null };
export type TokenState = "active" | "expired" | "revoked";

export const stateOf = ({ expires_at, revoked_at }: TokenDates): TokenState =>
  revoked_at ? "revoked" : Date.parse(expires_at) > Date.now() ? "active" : "expired";
