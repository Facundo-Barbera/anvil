import type { ComponentType } from "react";
import { requireAccess } from "@/lib/session";
import type { World } from "./items";
import { Switcher } from "./switcher";
import { loadWorld } from "./world";

type ProposalProps = { shape: ComponentType<{ world: World }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

export async function Proposal({ shape: Shape, searchParams }: ProposalProps) {
  const [owner, { data }] = await Promise.all([requireAccess("passkey"), searchParams]);
  const world = await loadWorld(owner, data);
  return (
    <>
      <Switcher data={{ recorded: world.recorded, asked: data === "mine" || data === "recorded" }} />
      <Shape key={String(world.recorded)} world={world} />
    </>
  );
}
