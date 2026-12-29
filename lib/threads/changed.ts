import "server-only";
import { after } from "next/server";
import { deliverDue } from "@/lib/webhooks/deliver";

export function threadChanged() {
  after(async () => {
    try {
      await deliverDue();
    } catch (error) {
      console.error("Webhooks were not sent", error instanceof Error ? error.message : "unknown");
    }
  });
}
