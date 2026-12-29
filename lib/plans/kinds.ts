export const kinds = {
  new: { label: "new", style: "box-new", key: "a thick border is new" },
  change: { label: "changed", style: "box-change", key: "a dashed border is changed" },
  check: { label: "check", style: "box", key: "a thin border is a check" },
  unchanged: { label: "unchanged", style: "box", key: "a thin border is unchanged" },
  "bar-change": { label: "change", style: "box", key: "plain bars change code or schema" },
  "bar-migrate": { label: "move", style: "hatch", key: "striped bars move data" },
  "bar-verify": { label: "check", style: "dots", key: "dotted bars check it" },
} as const;

export type Kind = keyof typeof kinds;

export const describeKinds = (used: Kind[], extra: string[] = []) => {
  const parts = [...(Object.keys(kinds) as Kind[]).filter((kind) => used.includes(kind)).map((kind) => kinds[kind].key), ...extra];
  const joined = parts.join(", ");
  return `${joined[0].toUpperCase()}${joined.slice(1)}.`;
};
