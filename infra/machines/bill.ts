import type { Expression } from "@aws-sdk/client-cost-explorer";
import { machineTags, type Bill, type BillLine } from "@anvil/protocol";
import { tellWeb } from "./web";

// Credits pay the bill, but they do not change what the work cost.
const spent: Expression = { Not: { Dimensions: { Key: "RECORD_TYPE", Values: ["Credit", "Refund"] } } };
const ofAnvil: Expression = { And: [spent, { Tags: { Key: machineTags.managed, Values: ["true"] } }] };

const day = (date: Date) => date.toISOString().slice(0, 10);

async function months(Filter: Expression, TimePeriod: { Start: string; End: string }) {
  const { CostExplorer } = await import("@aws-sdk/client-cost-explorer");
  const explorer = new CostExplorer({ region: "us-east-1" });
  const found = new Map<string, BillLine[]>();
  let NextPageToken: string | undefined;
  do {
    const page = await explorer.getCostAndUsage({
      TimePeriod,
      Filter,
      NextPageToken,
      Granularity: "MONTHLY",
      Metrics: ["UnblendedCost", "UsageQuantity"],
      GroupBy: [
        { Type: "DIMENSION", Key: "SERVICE" },
        { Type: "DIMENSION", Key: "USAGE_TYPE" },
      ],
    });
    for (const { TimePeriod: period, Groups } of page.ResultsByTime ?? []) {
      const month = `${period!.Start!.slice(0, 7)}-01`;
      const lines = (Groups ?? []).map(({ Keys, Metrics }) => ({
        service: Keys![0]!,
        usage_type: Keys![1]!,
        usd: Number(Metrics!.UnblendedCost!.Amount),
        quantity: Number(Metrics!.UsageQuantity!.Amount),
      }));
      found.set(month, [...(found.get(month) ?? []), ...lines.filter(({ usd }) => usd !== 0)]);
    }
    NextPageToken = page.NextPageToken;
  } while (NextPageToken);
  return found;
}

// This month and the one before, whose last days AWS adds later.
export async function readBill() {
  const now = new Date();
  const [year, month, date] = [now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()];
  const period = { Start: day(new Date(Date.UTC(year, month - 1, 1))), End: day(new Date(Date.UTC(year, month, date + 1))) };
  let bills: Bill[] = [];
  let error: string | null = null;
  try {
    const [account, anvil] = await Promise.all([months(spent, period), months(ofAnvil, period)]);
    bills = [...account].map(([month, lines]) => ({ month, account: lines, anvil: anvil.get(month) ?? [] }));
  } catch (problem) {
    error = problem instanceof Error ? problem.name : "unknown";
  }
  console.log(JSON.stringify({ bill: bills.map(({ month }) => month), error }));
  await tellWeb({ kind: "bill", read_at: now.toISOString(), bills, error });
}
