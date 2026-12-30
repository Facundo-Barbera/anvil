type Picture = { key: string; url: string; words: string };

// Each picture opens whole in a tab of its own. Here only its start shows, because a page can be very long.
export function Pictures({ label, items }: { label: string; items: Picture[] }) {
  return (
    <ul aria-label={label} className="grid gap-3 *:min-w-0 desk:grid-cols-[repeat(auto-fill,minmax(16rem,1fr))]">
      {items.map(({ key, url, words }) => (
        <li key={key}>
          <a href={url} target="_blank" rel="noreferrer" className="grid gap-1.5 text-sm">
            {/* The address leads to a signed link, which an image optimizer cannot follow. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={url} alt="" loading="lazy" className="h-64 w-full rounded-lg bg-tint object-contain object-top shadow-raised" />
            {words}
          </a>
        </li>
      ))}
    </ul>
  );
}
