import "server-only";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import {
  AdminCreateUserCommand,
  AdminGetUserCommand,
  AdminInitiateAuthCommand,
  AdminUpdateUserAttributesCommand,
  CompleteWebAuthnRegistrationCommand,
  DeleteWebAuthnCredentialCommand,
  InitiateAuthCommand,
  ListWebAuthnCredentialsCommand,
  RespondToAuthChallengeCommand,
  StartWebAuthnRegistrationCommand,
  type CompleteWebAuthnRegistrationRequest,
} from "@aws-sdk/client-cognito-identity-provider";
import { passkeyAttribute } from "@anvil/protocol";
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON, RegistrationResponseJSON } from "@simplewebauthn/browser";
import { cookieJar } from "../cookie-jar";
import { clientOf, cognito, isRefusal, proof } from "./pool";
import { accessIn, keepSession, rememberEmail } from "./session";
import { POOL } from "./switch";

const PASSKEY = `custom:${passkeyAttribute}`;

// In place of what Cognito gives for somebody who can sign in, so that no answer tells whose address it is.
// Those begin like this and have this length.
const decoy = () => `AYABe${randomBytes(1175).toString("base64url")}`;

async function findUser(name: string) {
  try {
    const { Username, UserAttributes = [] } = await cognito.send(new AdminGetUserCommand({ UserPoolId: POOL, Username: name }));
    const valueOf = (wanted: string) => UserAttributes.find(({ Name }) => Name === wanted)?.Value;
    return { id: Username!, email: valueOf("email") ?? "", hasPasskey: valueOf(PASSKEY) === "yes" };
  } catch (error) {
    if (error instanceof Error && error.name === "UserNotFoundException") return undefined;
    throw error;
  }
}

// What goes back with the answer. Only Cognito can read it.
async function begin(method: "code" | "passkey", id: string) {
  const client = await clientOf(method);
  const wanted = method === "code" ? "EMAIL_OTP" : "WEB_AUTHN";
  const { ChallengeName, ChallengeParameters, Session } = await cognito.send(
    new InitiateAuthCommand({
      AuthFlow: "USER_AUTH",
      ClientId: client.id,
      AuthParameters: { USERNAME: id, PREFERRED_CHALLENGE: wanted, SECRET_HASH: proof(client, id) },
    }),
  );
  if (ChallengeName !== wanted || !Session) throw new Error(`Cognito asked for ${ChallengeName} in place of ${wanted}`);
  return { session: Session, parameters: ChallengeParameters ?? {} };
}

// False when the answer is not right.
async function finish(method: "code" | "passkey", name: string, session: string, answer: Record<string, string>) {
  const user = await findUser(name);
  if (!user) return false;
  const client = await clientOf(method);
  try {
    const { AuthenticationResult } = await cognito.send(
      new RespondToAuthChallengeCommand({
        ClientId: client.id,
        ChallengeName: method === "code" ? "EMAIL_OTP" : "WEB_AUTHN",
        Session: session,
        ChallengeResponses: { USERNAME: user.id, SECRET_HASH: proof(client, user.id), ...answer },
      }),
    );
    if (!AuthenticationResult) return false;
    const jar = await cookieJar();
    keepSession(jar, AuthenticationResult);
    rememberEmail(jar, user.email);
    return true;
  } catch (error) {
    if (isRefusal(error)) return false;
    throw error;
  }
}

// An empty address is one that nobody may sign in with.
export async function sendCode(email: string) {
  const user = email && (await findUser(email));
  return user ? (await begin("code", user.id)).session : decoy();
}

export const checkCode = (email: string, session: string, code: string) => finish("code", email, session, { EMAIL_OTP_CODE: code });

// The browser is told which passkeys are good, because a password manager can have others for anvil that Cognito does not
// know, such as those from before it, and would offer them. Who cannot sign in gets one that does not exist, always the same.
export async function askPasskey(name: string): Promise<{ session: string; options: PublicKeyCredentialRequestOptionsJSON }> {
  const user = await findUser(name);
  if (!user?.hasPasskey) {
    const { secret } = await clientOf("passkey");
    const id = createHmac("sha256", secret).update(name.toLowerCase()).digest().subarray(0, 20).toString("base64url");
    const allowCredentials = [{ id, type: "public-key" as const, transports: ["internal" as const, "hybrid" as const] }];
    const options = { challenge: randomBytes(16).toString("base64url"), timeout: 180_000, userVerification: "required" as const, allowCredentials };
    return { session: decoy(), options };
  }
  const { session, parameters } = await begin("passkey", user.id);
  const options = JSON.parse(parameters.CREDENTIAL_REQUEST_OPTIONS ?? "null") as PublicKeyCredentialRequestOptionsJSON;
  return { session, options };
}

export const checkPasskey = (name: string, session: string, credential: unknown) =>
  finish("passkey", name, session, { CREDENTIAL: JSON.stringify(credential) });

// A new session of who the server already knows, by id or address. It gives their id.
export async function startServerSession(name: string) {
  const user = await findUser(name);
  if (!user) throw new Error("The user pool does not have this person");
  const client = await clientOf("server");
  const { AuthenticationResult } = await cognito.send(
    new AdminInitiateAuthCommand({
      UserPoolId: POOL,
      ClientId: client.id,
      AuthFlow: "CUSTOM_AUTH",
      AuthParameters: { USERNAME: user.id, SECRET_HASH: proof(client, user.id) },
    }),
  );
  keepSession(await cookieJar(), AuthenticationResult ?? {});
  return user.id;
}

// The id of the user with this address, who is made the first time. No email is sent.
export async function makeUser(email: string) {
  const known = await findUser(email);
  if (known) return known.id;
  const id = randomUUID();
  await cognito.send(
    new AdminCreateUserCommand({
      UserPoolId: POOL,
      Username: id,
      MessageAction: "SUPPRESS",
      UserAttributes: [
        { Name: "email", Value: email },
        { Name: "email_verified", Value: "true" },
      ],
    }),
  );
  return id;
}

// What follows is for the person of the session, who is known by then.
const own = async () => ({ AccessToken: accessIn(await cookieJar()) });

export async function askNewPasskey(email: string) {
  const { CredentialCreationOptions } = await cognito.send(new StartWebAuthnRegistrationCommand(await own()));
  const options = CredentialCreationOptions as unknown as PublicKeyCredentialCreationOptionsJSON;
  // Nothing is excluded: somebody can have deleted a passkey in their password manager that Cognito still has.
  // A password manager shows the name. Cognito has the id there.
  return { ...options, excludeCredentials: [], user: { ...options.user, name: email, displayName: email } };
}

const mark = (id: string, hasPasskey: boolean) =>
  cognito.send(
    new AdminUpdateUserAttributesCommand({ UserPoolId: POOL, Username: id, UserAttributes: [{ Name: PASSKEY, Value: hasPasskey ? "yes" : "" }] }),
  );

export async function keepNewPasskey(id: string, credential: RegistrationResponseJSON) {
  await cognito.send(new CompleteWebAuthnRegistrationCommand({ ...(await own()), Credential: JSON.parse(JSON.stringify(credential)) as CompleteWebAuthnRegistrationRequest["Credential"] }));
  await mark(id, true);
}

export async function listPasskeys() {
  const { Credentials = [] } = await cognito.send(new ListWebAuthnCredentialsCommand({ ...(await own()), MaxResults: 20 }));
  return Credentials.map(({ CredentialId, FriendlyCredentialName, CreatedAt }) => ({
    id: CredentialId!,
    friendly_name: FriendlyCredentialName,
    created_at: CreatedAt!.toISOString(),
  }));
}

export async function deletePasskey(person: string, id: string) {
  await cognito.send(new DeleteWebAuthnCredentialCommand({ ...(await own()), CredentialId: id }));
  if ((await listPasskeys()).length === 0) await mark(person, false);
}
