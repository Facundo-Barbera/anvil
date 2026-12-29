import { computeTypes } from "@anvil/protocol";
import { DataTable } from "@anvil/ui/data-table";
import { Item, ItemList } from "@anvil/ui/item-list";
import { Activity, Pause } from "lucide-react";

export function MachineTypes() {
  return (
    <section className="grid gap-3">
      <h2>Machine types</h2>
      <DataTable
        label="Machine types"
        rows={Object.entries(computeTypes)}
        rowKey={([name]) => name}
        columns={[
          { header: "Type", cell: ([name]) => name },
          { header: "Size", cell: ([, type]) => `${type.instanceType}, ${type.diskGiB} GB` },
          { header: "Per hour", numeric: true, cell: ([, type]) => `$${type.hourlyUsd}` },
        ]}
      />
      <p className="text-sm text-muted-foreground">
        Each project chooses its type in .anvil/workflow.yml. Without that file, a machine is ec2-small.
      </p>
    </section>
  );
}

export function Cleanup() {
  return (
    <section className="grid gap-3">
      <h2>Automatic cleanup</h2>
      <ItemList>
        <Item icon={Pause} title="Idle">
          <p className="text-sm text-muted-foreground">
            A machine with nothing to do for 10 minutes stops. An open desktop counts as something to do. Once its work is saved, it is removed after 4 hours.
          </p>
        </Item>
        <Item icon={Activity} title="Abandoned">
          <p className="text-sm text-muted-foreground">
            A machine that does not answer for 10 minutes is stopped, and its thread fails. You can continue the thread.
          </p>
        </Item>
      </ItemList>
      <p>Nothing else stops a machine by itself. You can stop one at any time.</p>
    </section>
  );
}
