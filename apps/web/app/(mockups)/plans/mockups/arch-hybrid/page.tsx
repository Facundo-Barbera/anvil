import type { Metadata } from "next";
import { Hybrid } from "../hybrid";
import { Proposal } from "../proposal";

export const metadata: Metadata = { title: "Recommended hybrid - anvil" };

export default function Page({ searchParams }: PageProps<"/plans/mockups/arch-hybrid">) {
  return <Proposal shape={Hybrid} searchParams={searchParams} />;
}
