import type { Metadata } from "next";
import { Lifecycle } from "../lifecycle";
import { Proposal } from "../proposal";

export const metadata: Metadata = { title: "Unified lifecycle - anvil" };

export default function Page({ searchParams }: PageProps<"/plans/mockups/arch-lifecycle">) {
  return <Proposal shape={Lifecycle} searchParams={searchParams} />;
}
