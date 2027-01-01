import "server-only";
import { addressHourlyUsd, computeTypes, diskGiBMonthUsd, fargateHourlyUsd, serverDiskGiB, serverMemoryGiB, type RunsOn } from "@anvil/protocol";
import { adminClient } from "@anvil/server/supabase/admin";

export type CostRow = {
  runs_on: string;
  // Set when it is not today's price of its type. It has the public address in it.
  hourly_usd: number | null;
  // All of its life, from the function hours of the database.
  hours: { on: number; disk: number };
};

export const COST_COLUMNS = "runs_on, hourly_usd, hours";
// A month on average. The page of the machines knows the month and divides by its hours, as AWS does.
const MONTH_HOURS = 730;

function costOf({ runs_on, hourly_usd, hours }: CostRow) {
  const type = computeTypes[runs_on as RunsOn];
  return hours.on * (hourly_usd ?? type.hourlyUsd + addressHourlyUsd) + (hours.disk * type.diskGiB * diskGiBMonthUsd) / MONTH_HOURS;
}

// Of the machines that build the images of environments, which are all of the smallest type.
export const environmentCost = (hours: number) => costOf({ runs_on: "ec2-small", hourly_usd: null, hours: { on: hours, disk: hours } });

export type ServerHours = { starts: number; hours: number; cpu_hours: number; builds: number; build_hours: number };

// Of the dev servers on Fargate, with the machines that make their containers. Memory comes in the same share for each CPU.
export const serverCost = ({ hours, cpu_hours, build_hours }: ServerHours) =>
  cpu_hours * (fargateHourlyUsd.cpu + serverMemoryGiB(1) * fargateHourlyUsd.memoryGiB) +
  hours * (addressHourlyUsd + (serverDiskGiB * diskGiBMonthUsd) / MONTH_HOURS) +
  environmentCost(build_hours);

export async function threadCosts(threadIds: string[]) {
  const { data, error } = await adminClient()
    .from("machines")
    .select(`thread_id, ${COST_COLUMNS}`)
    .in("thread_id", threadIds)
    .returns<(CostRow & { thread_id: string })[]>();
  if (error) throw new Error(`The cost could not be loaded: ${error.code}`);
  return (threadId: string) => totalCost(data.filter((row) => row.thread_id === threadId));
}

export const totalCost = (machines: CostRow[]) => machines.reduce((total, row) => total + costOf(row), 0);
