export const cents = (usd: number) => Math.round(usd * 100);

// Rounds the parts so that they add up to the rounded whole: the cents that are left go to the parts that lost most.
export function splitCents(parts: number[]) {
  const whole = cents(parts.reduce((total, part) => total + part, 0));
  const down = parts.map((part) => Math.floor(part * 100));
  const left = whole - down.reduce((total, part) => total + part, 0);
  const lucky = parts
    .map((part, index) => ({ index, lost: part * 100 - Math.floor(part * 100) }))
    .toSorted((a, b) => b.lost - a.lost)
    .slice(0, left);
  return down.map((part, index) => (part + (lucky.some((item) => item.index === index) ? 1 : 0)) / 100);
}
