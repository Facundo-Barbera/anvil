import "server-only";
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { BlockList } from "node:net";

const TIMEOUT_MS = 10_000;

const internal = new BlockList();
const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");

const ranges =
  "0.0.0.0/8 10.0.0.0/8 100.64.0.0/10 127.0.0.0/8 169.254.0.0/16 172.16.0.0/12 192.0.0.0/24 192.0.2.0/24 192.88.99.0/24 192.168.0.0/16 198.18.0.0/15 198.51.100.0/24 203.0.113.0/24 224.0.0.0/4 240.0.0.0/4 2001::/23 2001:db8::/32 2002::/16 3fff::/20";
for (const range of ranges.split(" ")) {
  const [net, prefix] = range.split("/");
  internal.addSubnet(net, Number(prefix), net.includes(":") ? "ipv6" : "ipv4");
}

const isPublic = ({ address, family }: LookupAddress) =>
  family === 4 ? !internal.check(address) : publicV6.check(address, "ipv6") && !internal.check(address, "ipv6");

export async function publicAddresses(url: string) {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addresses = await lookup(host, { all: true }).catch(() => []);
  return addresses.every(isPublic) ? addresses : [];
}

export function post(url: string, addresses: LookupAddress[], headers: Record<string, string>, body: string) {
  return new Promise<number>((resolve, reject) => {
    request(
      url,
      {
        method: "POST",
        headers,
        agent: false,
        signal: AbortSignal.timeout(TIMEOUT_MS),
        lookup: (_host, options, done) =>
          options.all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family),
      },
      (response) => {
        response.destroy();
        resolve(response.statusCode ?? 0);
      },
    )
      .on("error", reject)
      .end(body);
  });
}
