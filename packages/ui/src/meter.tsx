type MeterProps = { label: string; valueText: string; value: number; max: number; dots: number; legend: string };

export function Meter({ label, valueText, value, max, dots, legend }: MeterProps) {
  const used = Math.floor((value * dots) / max);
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
        <svg viewBox={`0 0 ${dots * 8} 8`} width={dots * 12} className="block h-auto max-w-full" aria-hidden>
          {Array.from({ length: dots }, (_, index) => (
            <circle
              key={index}
              cx={index * 8 + 4}
              cy={4}
              r={index < used ? 3 : 1.25}
              className={index < used ? "fill-foreground" : "fill-muted-foreground"}
            />
          ))}
        </svg>
      </div>
      <p className="inline-flex items-center gap-1 text-sm text-muted-foreground">
        <svg viewBox="0 0 8 8" className="size-2.5" aria-hidden>
          <circle cx={4} cy={4} r={3} className="fill-foreground" />
        </svg>
        {legend}
      </p>
    </div>
  );
}
