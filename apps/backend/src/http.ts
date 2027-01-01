import type { Writable } from "node:stream";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// What the address of a function gets and answers, see "Invoking Lambda function URLs" of AWS.
export type HttpEvent = {
  rawPath: string;
  rawQueryString: string;
  headers: Record<string, string>;
  cookies?: string[];
  body?: string;
  isBase64Encoded: boolean;
  requestContext: { domainName: string; http: { method: string } };
};

declare const awslambda: {
  streamifyResponse<Event>(handler: (event: Event, stream: Writable) => Promise<void>): unknown;
  HttpResponseStream: { from(stream: Writable, about: { statusCode: number; headers: Record<string, string> }): Writable };
};
export const { streamifyResponse } = awslambda;

export function requestOf({ rawPath, rawQueryString, headers, body, isBase64Encoded, requestContext }: HttpEvent) {
  const { domainName, http } = requestContext;
  const hasBody = body !== undefined && http.method !== "GET" && http.method !== "HEAD";
  return new Request(`https://${domainName}${rawPath}${rawQueryString && `?${rawQueryString}`}`, {
    method: http.method,
    headers,
    body: hasBody ? Buffer.from(body, isBase64Encoded ? "base64" : "utf8") : undefined,
  });
}

export async function send({ status, headers, body }: Response, to: Writable) {
  const stream = awslambda.HttpResponseStream.from(to, { statusCode: status, headers: Object.fromEntries(headers) });
  // AWS sends the status with the first bytes, also when there are none.
  stream.write("");
  if (body) await pipeline(Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]), stream);
  else await new Promise<void>((done) => stream.end(done));
}
