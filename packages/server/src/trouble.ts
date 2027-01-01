import "server-only";
import { troubleMetric } from "@anvil/protocol";
import { later } from "./later";
import { once } from "./once";
import { awsAccess } from "./router/aws";

const metrics = once(async () => {
  const { CloudWatchClient, PutMetricDataCommand } = await import("@aws-sdk/client-cloudwatch");
  return { PutMetricDataCommand, client: new CloudWatchClient(awsAccess()) };
});

async function count() {
  try {
    const { client, PutMetricDataCommand } = await metrics();
    const { namespace, metricName } = troubleMetric;
    await client.send(new PutMetricDataCommand({ Namespace: namespace, MetricData: [{ MetricName: metricName, Value: 1, Unit: "Count" }] }));
  } catch (error) {
    console.error("A problem of the database was not counted", error instanceof Error ? error.name : "unknown");
  }
}

// The database did not answer, or took too long. AWS counts these, and its alarm wakes the flows function, which tells a bot
// without asking the database. It starts at once, because what asked may go on waiting for long.
export function tellTrouble() {
  const counted = count();
  later(() => counted);
}
