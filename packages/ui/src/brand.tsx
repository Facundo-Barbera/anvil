import type { SidebarLink } from "./sidebar";

export type BrandProps = { link: SidebarLink; home: string; product: string };

export function Brand({ link: Link, home, product }: BrandProps) {
  return (
    <Link
      href={home}
      aria-label={`BiXKU ${product}`}
      className="inline-flex items-center gap-2 self-start rounded-md p-1 text-sm font-medium text-foreground no-underline touch:min-h-11"
    >
      <span className="logo w-22" />
      <span className="border-l pl-2 text-muted-foreground">{product}</span>
    </Link>
  );
}
