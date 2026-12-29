import { SSMClient, StartSessionCommand, TargetNotConnected } from "@aws-sdk/client-ssm";
import { desktopPort } from "@anvil/protocol";

const ssm = new SSMClient();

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
