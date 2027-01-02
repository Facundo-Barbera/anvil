import type { Metadata } from "next";
import { Projects } from "../projects";
import { Proposal } from "../proposal";

export const metadata: Metadata = { title: "Project-centric - anvil" };

export default function Page({ searchParams }: PageProps<"/plans/mockups/arch-projects">) {
  return <Proposal shape={Projects} searchParams={searchParams} />;
}
