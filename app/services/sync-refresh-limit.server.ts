import { BlockList, isIP } from "node:net";

const WINDOW_MS = 60_000;
const MAX_PER_IP = 30;
const MAX_TOTAL = 300;
const googleFrontend = new BlockList();
// The shared VM firewall allows Nginx traffic from these GFE IPv4 ranges.
googleFrontend.addSubnet("35.191.0.0", 16);
googleFrontend.addSubnet("130.211.0.0", 22);

let windowEndsAt = 0;
let total = 0;
const requestsByIp = new Map<string, number>();

export function checkSyncRefreshLimit(ip: string, now = performance.now()): number | undefined {
  if (now >= windowEndsAt) {
    windowEndsAt = now + WINDOW_MS;
    total = 0;
    requestsByIp.clear();
  }
  const count = requestsByIp.get(ip) ?? 0;
  if (total >= MAX_TOTAL || count >= MAX_PER_IP) {
    return Math.ceil((windowEndsAt - now) / 1000);
  }
  total++;
  requestsByIp.set(ip, count + 1);
}

export function getSyncClientIp(
  forwardedFor: string | null,
  peer: string | undefined,
  hosted: boolean,
  cloudRun: boolean,
): string {
  const chain = hosted ? (forwardedFor?.split(",").map(address => address.trim()) ?? []) : [];
  const lastHop = chain.at(-1);
  // The external load balancer appends client IP and forwarding-rule IP.
  // Nginx on the shared VM also appends its actual peer (the Google frontend).
  const viaSharedVm = lastHop && isIP(lastHop) === 4 && googleFrontend.check(lastHop);
  const forwardedClient = cloudRun ? chain.at(-2) : viaSharedVm ? chain.at(-3) : undefined;
  if (forwardedClient && isIP(forwardedClient)) return forwardedClient;
  return peer || "unknown";
}
