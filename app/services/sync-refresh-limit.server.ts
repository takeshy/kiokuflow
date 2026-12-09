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
  metadataHost = process.env.GCE_METADATA_HOST || process.env.GCE_METADATA_IP,
): string {
  const address = peer?.replace(/^::ffff:(?=\d+\.)/i, "") || "unknown";
  if (!hosted || !forwardedFor || !isIP(address)) return address;
  // Shared VM deploy.py publishes this container on loopback. Connections
  // from the host Nginx arrive through the KiokuFlow Docker bridge gateway.
  const sharedVm = metadataHost === "172.28.1.1:8088" && address === "172.28.1.1";
  const cloudRunProxy = cloudRun && (
    address === "::1" || address === "127.0.0.1" ||
    (isIP(address) === 4 && (address.startsWith("169.254.") || googleFrontend.check(address)))
  );
  if (!sharedVm && !cloudRunProxy) return address;

  const chain = forwardedFor.split(",").map(hop => hop.trim());
  // The external load balancer appends client IP and forwarding-rule IP.
  // Nginx on the shared VM also appends its actual peer (the Google frontend).
  if (sharedVm) {
    const frontend = chain.pop();
    if (!frontend || isIP(frontend) !== 4 || !googleFrontend.check(frontend)) return address;
  }
  const balancer = chain.pop();
  const client = chain.pop();
  return balancer && isIP(balancer) && client && isIP(client) ? client : address;
}
