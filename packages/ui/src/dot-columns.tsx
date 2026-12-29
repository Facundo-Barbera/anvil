type DotColumnsProps = {
  label: string;
  columns: { label: string; value: number; text: string }[];
  unit: number;
};

export function DotColumns({ label, columns, unit }: DotColumnsProps) {
  const counts = columns.map(({ value }) => Math.round(value / unit));
  const rows = Math.max(1, ...counts);
  return (
    <div className="grid gap-1" style={{ maxWidth: columns.length * 24 }}>
      <svg role="img" aria-label={label} viewBox={`0 0 ${columns.length * 8} ${rows * 8}`} className="block w-full">
        {columns.map((column, x) => (
          <g key={column.label} className="fill-foreground hover:fill-link">
            <title>{`${column.label}: ${column.text}`}</title>
            <rect x={x * 8} width={8} height={rows * 8} className="fill-transparent" />
            {counts[x] ? (
              Array.from({ length: counts[x] }, (_, y) => (
                <circle key={y} cx={x * 8 + 4} cy={(rows - y) * 8 - 4} r={3} />
              ))
            ) : (
              <circle cx={x * 8 + 4} cy={rows * 8 - 4} r={1.25} className="fill-muted-foreground" />
            )}
          </g>
        ))}
      </svg>
      <p aria-hidden className="flex justify-between gap-2 text-xs text-muted-foreground">
        <span>{columns[0]?.label}</span>
        {columns.length > 3 && <span>{columns.at(-1)?.label}</span>}
      </p>
    </div>
  );
}
