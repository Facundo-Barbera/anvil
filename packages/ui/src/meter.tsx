type Dot = "used" | "expected" | "rest";

type MeterProps = {
  label: string;
  valueText: string;
  value: number;
  max: number;
  expected?: number;
  dots?: number;
  perRow?: number;
  legend: Partial<Record<Dot, string>>;
};

const dotStyle: Record<Dot, { r: number; className: string }> = {
  used: { r: 3, className: "fill-foreground" },
  expected: { r: 2.25, className: "fill-none stroke-foreground stroke-[1.5]" },
  rest: { r: 1.25, className: "fill-muted-foreground" },
};

const kinds: Dot[] = ["used", "expected", "rest"];

export function Meter({
  label,
  valueText,
  value,
  max,
  expected = value,
  dots = 40,
  perRow = 20,
  legend,
}: MeterProps) {
  const used = Math.floor((value * dots) / max);
  const ahead = Math.ceil((expected * dots) / max);
  const rows = Math.ceil(dots / perRow);
  const kindOf = (index: number): Dot =>
    index < used ? "used" : index < ahead && expected > value ? "expected" : "rest";

  return (
    <div className="grid gap-2">
      <div
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={Math.min(value, max)}
        aria-valuetext={valueText}
      >
        <svg
          viewBox={`0 0 ${perRow * 8} ${rows * 8}`}
          width={perRow * 12}
          className="block h-auto max-w-full"
          aria-hidden
        >
          {Array.from({ length: dots }, (_, index) => (
            <circle
              key={index}
              cx={(index % perRow) * 8 + 4}
              cy={Math.floor(index / perRow) * 8 + 4}
              {...dotStyle[kindOf(index)]}
            />
          ))}
        </svg>
      </div>
      <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted-foreground">
        {kinds
          .filter((kind) => legend[kind])
          .map((kind) => (
            <span key={kind} className="inline-flex items-center gap-1">
              <svg viewBox="0 0 8 8" className="size-2.5" aria-hidden>
                <circle cx={4} cy={4} {...dotStyle[kind]} />
              </svg>
              {legend[kind]}
            </span>
          ))}
      </p>
    </div>
  );
}
