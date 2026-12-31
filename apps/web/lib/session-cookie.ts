type Cookie = { name: string; value: string };

const SESSION = /^sb-.+-auth-token(\.\d+)?$/;
const ENCODED = "base64-";

// The session of a person as its cookies hold it, in one piece. The server and the pages read it the same way.
export const sessionIn = (cookies: Cookie[]) =>
  cookies
    .filter(({ name }) => SESSION.test(name))
    .sort((one, other) => one.name.localeCompare(other.name, "en", { numeric: true }))
    .map(({ value }) => value)
    .join("");

// The token that the database takes, and when it ends. Both are plain letters and numbers, so the rest needs no decoding.
export function openSession(session: string) {
  try {
    const text = session.startsWith(ENCODED) ? atob(session.slice(ENCODED.length).replaceAll("-", "+").replaceAll("_", "/")) : session;
    const { access_token: token, expires_at: ends } = JSON.parse(text) as { access_token: string; expires_at: number };
    return { token, endsAt: Number(ends) * 1000 || 0 };
  } catch {
    return null;
  }
}
