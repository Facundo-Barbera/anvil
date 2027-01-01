import "server-only";
import { createHmac } from "node:crypto";
import {
  CognitoIdentityProviderClient,
  DescribeUserPoolClientCommand,
  ListUserPoolClientsCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import { signInMethods, type SignInMethod } from "@anvil/protocol";
import { once } from "@anvil/server/once";
import { awsAccess } from "@anvil/server/router/aws";
import { POOL } from "./switch";

type Client = { method: SignInMethod; id: string; secret: string };

export const cognito = new CognitoIdentityProviderClient({
  ...awsAccess(),
  maxAttempts: 2,
  requestHandler: { connectionTimeout: 2_000, requestTimeout: 8_000 },
});

// They come from the pool, so that nothing has to keep their secrets or learn their ids after a release.
const clients = once(async () => {
  const { UserPoolClients = [] } = await cognito.send(new ListUserPoolClientsCommand({ UserPoolId: POOL, MaxResults: 20 }));
  return Promise.all(
    signInMethods.map(async (method): Promise<Client> => {
      const id = UserPoolClients.find(({ ClientName }) => ClientName === method)?.ClientId;
      const found = await cognito.send(new DescribeUserPoolClientCommand({ UserPoolId: POOL, ClientId: id }));
      const secret = found.UserPoolClient?.ClientSecret;
      if (!id || !secret) throw new Error(`The user pool has no client ${method}`);
      return { method, id, secret };
    }),
  );
});

export async function clientOf(method: SignInMethod) {
  return (await clients()).find((client) => client.method === method)!;
}

export const clientById = async (id: string) => (await clients()).find((client) => client.id === id);

// Cognito takes a secret only in this form, for one user at a time.
export const proof = ({ id, secret }: Client, username: string) =>
  createHmac("sha256", secret).update(username + id).digest("base64");

const REFUSALS = ["NotAuthorizedException", "CodeMismatchException", "ExpiredCodeException", "UserNotFoundException", "UserNotConfirmedException"];

// Cognito answered, and its answer is no. Everything else says nothing about the person.
export const isRefusal = (error: unknown) => error instanceof Error && REFUSALS.includes(error.name);
