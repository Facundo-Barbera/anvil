import { Choice, type Option } from "@anvil/ui/choice";

// A filter of a table, which says what it is about next to what is chosen.
export function Pick({ label, options, value, onChange }: { label: string; options: Option[]; value: string; onChange: (value: string) => void }) {
  const chosen = options.find((option) => option.value === value)?.label ?? "None";
  return (
    <Choice
      label={label}
      options={options}
      value={value}
      onChange={onChange}
      className="bg-muted text-foreground"
      trigger={
        <span className="truncate">
          {label}: {chosen}
        </span>
      }
    />
  );
}
