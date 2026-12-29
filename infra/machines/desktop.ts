import {
  DescribeSessionsCommand,
  SSMClient,
  StartSessionCommand,
  TargetNotConnected,
  TerminateSessionCommand,
} from "@aws-sdk/client-ssm";
import { desktopPort } from "@anvil/protocol";

const ssm = new SSMClient();
const connectLimit = 60_000;

export async function openDesktop(id: string) {
  try {
    const { StreamUrl, TokenValue } = await ssm.send(
      new StartSessionCommand({
        Target: id,
        DocumentName: process.env.DESKTOP_DOCUMENT,
        Parameters: { portNumber: [String(desktopPort)] },
      }),
    );
    if (!StreamUrl || !TokenValue) throw new Error("Session Manager returned no connection");
    return { url: StreamUrl, token: TokenValue };
  } catch (error) {
    if (error instanceof TargetNotConnected) return null;
    throw error;
  }
}

export async function endUnusedSessions(isWatched: (id: string) => boolean, now: number) {
  const { Sessions = [] } = await ssm.send(new DescribeSessionsCommand({ State: "Active" }));
  const unused = Sessions.filter(
    ({ SessionId, StartDate, Status, Target }) =>
      SessionId?.startsWith(`${process.env.AWS_LAMBDA_FUNCTION_NAME}-`) &&
      now - StartDate!.getTime() >= connectLimit &&
      (Status !== "Connected" || !isWatched(Target!)),
  );
  await Promise.all(unused.map(({ SessionId }) => ssm.send(new TerminateSessionCommand({ SessionId }))));
}
