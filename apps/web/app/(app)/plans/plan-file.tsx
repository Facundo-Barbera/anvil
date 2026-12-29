import { Disclosure } from "@anvil/ui/disclosure";
import type { StoredPlan } from "@/lib/plans/store";

export function PlanFile({ plan }: { plan: Pick<StoredPlan, "version" | "html" | "sha256"> }) {
  return (
    <Disclosure title="Plan file with the drawn diagram">
      <p className="text-xs text-muted-foreground">sha256 {plan.sha256}</p>
      <iframe
        className="h-[75vh] w-full rounded-lg border"
        title={`Plan version ${plan.version}`}
        sandbox=""
        referrerPolicy="no-referrer"
        srcDoc={plan.html}
      />
    </Disclosure>
  );
}
