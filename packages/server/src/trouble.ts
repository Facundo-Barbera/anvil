import "server-only";
import { troubleAlarm, troubleMetric } from "@anvil/protocol";
import { later } from "./later";
import { once } from "./once";
import { awsAccess } from "./router/aws";

const metrics = once(async () => {
  const { CloudWatchClient, ...commands } = await import("@aws-sdk/client-cloudwatch");
  return { ...commands, client: new CloudWatchClient(awsAccess()) };
});

export async function countTrouble(value: number) {
  try {
    const { client, PutMetricDataCommand } = await metrics();
    const { namespace, metricName } = troubleMetric;
    await client.send(new PutMetricDataCommand({ Namespace: namespace, MetricData: [{ MetricName: metricName, Value: value, Unit: "Count" }] }));
  } catch (error) {
    console.error("A problem of the database was not counted", error instanceof Error ? error.name : "unknown");
  }
}

// The database did not answer, or took too long. AWS counts these, and its alarm wakes the flows function, which tells a bot
// without asking the database. It starts at once, because what asked may go on waiting for long.
export function tellTrouble() {
  const counted = countTrouble(1);
  later(() => counted);
}

export async function isInTrouble() {
  const { client, DescribeAlarmsCommand } = await metrics();
  const { MetricAlarms = [] } = await client.send(new DescribeAlarmsCommand({ AlarmNames: [troubleAlarm.name] }));
  return MetricAlarms[0]?.StateValue === "ALARM";
}
