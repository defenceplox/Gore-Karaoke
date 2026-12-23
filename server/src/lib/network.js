import os from 'os';

/** Returns all non-loopback IPv4 addresses on this machine. */
export function getLanIPs() {
  const ips = [];
  for (const ifaces of Object.values(os.networkInterfaces())) {
    for (const addr of ifaces || []) {
      if (addr.family === 'IPv4' && !addr.internal) {
        ips.push(addr.address);
      }
    }
  }
  return [...new Set(ips)];
}

/** Extra IPs to include in the cert SAN (useful in Docker / port forwarding). */
export function getExtraCertIPs() {
  return (process.env.CERT_EXTRA_IPS || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}
