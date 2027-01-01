import { addressHourlyUsd, computeTypes } from "@anvil/protocol";
import { DataTable } from "@anvil/ui/data-table";
import { Disclosure } from "@anvil/ui/disclosure";

export function About() {
  return (
    <Disclosure title="Cleanup and machine types">
      <p>
        An idle machine is removed after 10 minutes, or as soon as you settle or cancel its thread. Its work is saved first,
        and a new message starts another one with the conversation and the files. An open desktop keeps it on. A machine
        whose work cannot be saved is kept.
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
