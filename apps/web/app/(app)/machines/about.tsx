import { addressHourlyUsd, computeTypes } from "@anvil/protocol";
import { DataTable } from "@anvil/ui/data-table";
import { Disclosure } from "@anvil/ui/disclosure";

export function About() {
  return (
    <Disclosure title="Cleanup and machine types">
      <p>
        An idle machine stops after 10 minutes and is removed 4 hours later, once its work is saved. When you settle or
        cancel its thread it is removed as soon as the work is saved, and a new message starts another one with that work.
        An open desktop keeps it on. A machine that does not answer for 10 minutes is stopped, and its thread can be continued.
      </p>
      <DataTable
        label="Machine types"
        rows={Object.entries(computeTypes)}
        rowKey={([name]) => name}
        columns={[
          { header: "Type", cell: ([name]) => name },
          { header: "Size", cell: ([, type]) => `${type.instanceType}, ${type.diskGiB} GB` },
          { header: "Per hour", numeric: true, cell: ([, type]) => `$${(type.hourlyUsd + addressHourlyUsd).toFixed(4)}` },
        ]}
      />
      <p className="text-sm text-muted-foreground">
        A project chooses its type in .anvil/workflow.yml; the default is ec2-small. The price per hour has the public address in it.
      </p>
    </Disclosure>
  );
}
