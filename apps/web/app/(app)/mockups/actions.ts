"use server";

import { revalidatePath } from "next/cache";
import { requireAccess } from "@/lib/session";
import { deleteMockup } from "@anvil/server/mockups/store";
import { z } from "zod";

export async function removeMockup(id: string): Promise<{ error?: string }> {
  const { id: ownerId } = await requireAccess("passkey");
  try {
    if (!(await deleteMockup({ ownerId, projectIds: null }, { id: z.uuid().parse(id) }))) return { error: "This mockup is no longer there." };
  } catch (error) {
    console.error("Deleting a mockup failed", error instanceof Error ? error.message : "unknown");
    return { error: "The mockup was not deleted. Try again." };
  }
  revalidatePath("/mockups");
  return {};
}
