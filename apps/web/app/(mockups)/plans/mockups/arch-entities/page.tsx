import type { Metadata } from "next";
import { Entities } from "../entities";
import { Proposal } from "../proposal";

export const metadata: Metadata = { title: "Distinct entities - anvil" };

export default function Page({ searchParams }: PageProps<"/plans/mockups/arch-entities">) {
  return <Proposal shape={Entities} searchParams={searchParams} />;
}
