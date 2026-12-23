/**
 * certGen.js
 *
 * Auto-generates a local CA + signed server cert using only Node's built-in
 * crypto module (no node-forge / OpenSSL / mkcert dependency).
 *
 * On first run: creates certs/rootCA.pem, certs/server.pem, certs/server-key.pem
 * Phones: visit https://<lan-ip>:3443/rootCA.pem (or http://<lan-ip>:3000/rootCA.pem)
 * and install the CA to trust HTTPS.
 */

import fs from 'fs';
import path from 'path';
import {
  generateKeyPairSync,
  createSign,
  createHash,
  createPrivateKey,
  X509Certificate,
} from 'node:crypto';
import { getLanIPs, getExtraCertIPs } from './network.js';

const CA_VALID_YEARS   = 10;
const CERT_VALID_YEARS = 2;
const RENEW_BEFORE_DAYS = 30;

// ── Minimal DER encoder (X.509 v3) ──────────────────────────────────────────

function derLength(len) {
  if (len < 0x80) return Buffer.from([len]);
  const bytes = [];
  let n = len;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n = Math.floor(n / 256);
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function der(tag, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.concat(content);
  return Buffer.concat([Buffer.from([tag]), derLength(buf.length), buf]);
}

const seq = (...items) => der(0x30, Buffer.concat(items));
const setOf = (...items) => der(0x31, Buffer.concat(items));
const explicit = (num, content) => der(0xa0 | num, content);
const utf8 = (str) => der(0x0c, Buffer.from(str, 'utf8'));
const boolTrue = () => der(0x01, Buffer.from([0xff]));

function derOid(dotted) {
  const parts = dotted.split('.').map(Number);
  const bytes = [40 * parts[0] + parts[1]];
  for (const arc of parts.slice(2)) {
    if (arc < 128) {
      bytes.push(arc);
      continue;
    }
    const stack = [];
    let n = arc;
    while (n > 0) {
      stack.unshift(n & 0x7f);
      n = Math.floor(n / 128);
    }
    for (let i = 0; i < stack.length - 1; i++) bytes.push(stack[i] | 0x80);
    bytes.push(stack[stack.length - 1]);
  }
  return der(0x06, Buffer.from(bytes));
}

function derIntSmall(n) {
  if (n === 0) return der(0x02, Buffer.from([0]));
  const bytes = [];
  let v = n;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  let buf = Buffer.from(bytes);
  if (buf[0] & 0x80) buf = Buffer.concat([Buffer.from([0]), buf]);
  return der(0x02, buf);
}

function derIntBuffer(buf) {
  let i = 0;
  while (i < buf.length - 1 && buf[i] === 0) i++;
  let b = buf.subarray(i);
  if (b.length === 0) b = Buffer.from([0]);
  if (b[0] & 0x80) b = Buffer.concat([Buffer.from([0]), b]);
  return der(0x02, b);
}

function derTime(date) {
  const pad = (n, w = 2) => String(n).padStart(w, '0');
  const y = date.getUTCFullYear();
  const tail = `${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}`
    + `${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`;
  if (y >= 1950 && y <= 2049) {
    return der(0x17, Buffer.from(`${pad(y % 100)}${tail}`, 'ascii')); // UTCTime
  }
  return der(0x18, Buffer.from(`${pad(y, 4)}${tail}`, 'ascii')); // GeneralizedTime
}

function bitString(bytes, unusedBits = 0) {
  return der(0x03, Buffer.concat([Buffer.from([unusedBits]), bytes]));
}

function derName(attrs) {
  return seq(...attrs.map(([oid, value]) =>
    setOf(seq(derOid(oid), utf8(value)))
  ));
}

const SHA256_WITH_RSA = seq(
  derOid('1.2.840.113549.1.1.11'),
  der(0x05, Buffer.alloc(0)), // NULL parameters
);

function extension(oid, critical, valueDer) {
  const parts = [derOid(oid)];
  if (critical) parts.push(boolTrue());
  parts.push(der(0x04, valueDer));
  return seq(...parts);
}

function readDer(buf, offset) {
  const tag = buf[offset++];
  let len = buf[offset++];
  if (len & 0x80) {
    const count = len & 0x7f;
    len = 0;
    for (let i = 0; i < count; i++) len = len * 256 + buf[offset++];
  }
  return { tag, content: buf.subarray(offset, offset + len), next: offset + len };
}

function keyIdentifier(spkiDer) {
  const outer = readDer(spkiDer, 0);
  const alg   = readDer(outer.content, 0);
  const bit   = readDer(outer.content, alg.next);
  // BIT STRING content: first byte is unused-bit count, rest is subjectPublicKey
  return createHash('sha1').update(bit.content.subarray(1)).digest();
}

function ipv4Bytes(ip) {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some(p => !Number.isInteger(p) || p < 0 || p > 255)) return null;
  return Buffer.from(parts);
}

function generalNames(hosts, ips) {
  const names = [];
  for (const host of hosts) {
    names.push(der(0x82, Buffer.from(host, 'ascii'))); // [2] dNSName
  }
  for (const ip of ips) {
    const bytes = ipv4Bytes(ip);
    if (bytes) names.push(der(0x87, bytes)); // [7] iPAddress (IPv4)
  }
  return seq(...names);
}

function toPem(derBuf, label) {
  const b64 = derBuf.toString('base64').match(/.{1,64}/g).join('\n');
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

function generateRsaKeyPair() {
  return generateKeyPairSync('rsa', {
    modulusLength: 2048,
    publicExponent: 0x10001,
  });
}

function buildCertificate({
  subjectAttrs,
  issuerDer,
  publicKey,
  signingPrivateKey,
  notBefore,
  notAfter,
  extensions,
}) {
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const subjectDer = derName(subjectAttrs);
  const serial = createHash('sha256')
    .update(subjectDer)
    .update(spki)
    .update(String(notBefore.getTime()))
    .digest()
    .subarray(0, 16);
  serial[0] = (serial[0] & 0x7f) | 0x40; // positive, non-zero

  const tbs = seq(
    explicit(0, derIntSmall(2)), // version v3
    derIntBuffer(serial),
    SHA256_WITH_RSA,
    issuerDer || subjectDer,
    seq(derTime(notBefore), derTime(notAfter)),
    subjectDer,
    spki, // SubjectPublicKeyInfo is already a DER SEQUENCE
    explicit(3, seq(...extensions)),
  );

  const signer = createSign('sha256');
  signer.update(tbs);
  const signature = signer.sign(signingPrivateKey);
  const derBuf = seq(tbs, SHA256_WITH_RSA, bitString(signature, 0));
  return { der: derBuf, pem: toPem(derBuf, 'CERTIFICATE') };
}

function certify({ subjectAttrs, issuerDer, publicKey, signingPrivateKey, days, extensions }) {
  const notBefore = new Date(Date.now() - 5 * 60 * 1000); // allow 5 min clock skew
  const notAfter = new Date(notBefore.getTime() + days * 24 * 60 * 60 * 1000);
  return buildCertificate({ subjectAttrs, issuerDer, publicKey, signingPrivateKey, notBefore, notAfter, extensions });
}

function generateCA() {
  const { publicKey, privateKey } = generateRsaKeyPair();
  const attrs = [
    ['2.5.4.3',  'Gore Karaoke Local CA'],
    ['2.5.4.10', 'Gore Karaoke'],
    ['2.5.4.11', 'Party Infrastructure'],
  ];
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const ski = keyIdentifier(spki);
  const extensions = [
    extension('2.5.29.19', true, seq(boolTrue())),            // basicConstraints CA:TRUE
    extension('2.5.29.15', true, bitString(Buffer.from([0x06]), 1)), // keyCertSign + cRLSign
    extension('2.5.29.14', false, der(0x04, ski)),           // subjectKeyIdentifier
  ];
  const cert = certify({
    subjectAttrs: attrs,
    issuerDer: null,
    publicKey,
    signingPrivateKey: privateKey,
    days: CA_VALID_YEARS * 365,
    extensions,
  });
  return {
    cert,
    subjectDer: derName(attrs),
    privateKey,
    ski,
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

function generateServerCert(ca, lanIPs) {
  const { publicKey, privateKey } = generateRsaKeyPair();
  const spki = publicKey.export({ type: 'spki', format: 'der' });
  const ski = keyIdentifier(spki);
  const hosts = ['localhost'];
  const extensions = [
    extension('2.5.29.19', false, seq()), // basicConstraints cA:false
    extension('2.5.29.15', true, bitString(Buffer.from([0xa0]), 5)), // digitalSignature + keyEncipherment
    extension('2.5.29.37', false, seq(derOid('1.3.6.1.5.5.7.3.1'))), // extKeyUsage serverAuth
    extension('2.5.29.17', false, generalNames(hosts, ['127.0.0.1', ...lanIPs])), // subjectAltName
    extension('2.5.29.14', false, der(0x04, ski)),           // subjectKeyIdentifier
    extension('2.5.29.35', false, seq(der(0x80, ca.ski))),   // authorityKeyIdentifier
  ];
  const cert = certify({
    subjectAttrs: [['2.5.4.3', 'Gore Karaoke']],
    issuerDer: ca.subjectDer,
    publicKey,
    signingPrivateKey: ca.privateKey,
    days: CERT_VALID_YEARS * 365,
    extensions,
  });
  return {
    cert,
    keyPem: privateKey.export({ type: 'pkcs8', format: 'pem' }),
  };
}

// ── Existing cert validation ─────────────────────────────────────────────────

function getCertIPs(x509) {
  const ips = new Set();
  const san = x509.subjectAltName || '';
  for (const match of san.matchAll(/IP Address:([0-9a-fA-F:.]+)/g)) {
    ips.add(match[1]);
  }
  return ips;
}

function checkExistingCert(certPath, keyPath, caCertPath, requiredIPs) {
  if (!fs.existsSync(certPath) || !fs.existsSync(keyPath) || !fs.existsSync(caCertPath)) {
    return { valid: false, reason: 'missing cert files' };
  }

  let cert;
  try {
    cert = new X509Certificate(fs.readFileSync(certPath));
    new X509Certificate(fs.readFileSync(caCertPath));
  } catch {
    return { valid: false, reason: 'cert file is corrupt or unreadable' };
  }

  try {
    const key = createPrivateKey(fs.readFileSync(keyPath));
    if (!cert.checkPrivateKey(key)) {
      return { valid: false, reason: 'server key does not match certificate' };
    }
  } catch {
    return { valid: false, reason: 'private key is corrupt or unreadable' };
  }

  const now = Date.now();
  const validTo = new Date(cert.validTo).getTime();
  const renewAfter = validTo - RENEW_BEFORE_DAYS * 24 * 60 * 60 * 1000;
  if (now >= validTo) {
    return { valid: false, reason: `cert expired on ${new Date(validTo).toDateString()}` };
  }
  if (now >= renewAfter) {
    return {
      valid: false,
      reason: `cert expires soon (${new Date(validTo).toDateString()}) — renewing early`,
    };
  }

  const certIPs = getCertIPs(cert);
  const missing = requiredIPs.filter(ip => !certIPs.has(ip));
  if (missing.length > 0) {
    return { valid: false, reason: `LAN IP(s) not covered by cert: ${missing.join(', ')}` };
  }

  return { valid: true };
}

/**
 * Ensures HTTPS certs exist on disk and are still valid.
 * Regenerates when files are missing/corrupt, near expiry, key mismatch, or
 * when the machine's LAN IPs changed.
 */
export function ensureCerts(certPath, keyPath, caCertPath) {
  const lanIPs = [...new Set([...getLanIPs(), ...getExtraCertIPs()])];
  const check  = checkExistingCert(certPath, keyPath, caCertPath, lanIPs);

  if (check.valid) return;

  console.log(`🔐 Cert check: ${check.reason}`);
  console.log('🔐 Generating self-signed CA + server cert (RSA 2048, node:crypto)...');
  console.log(`   Covering: localhost, 127.0.0.1${lanIPs.length ? ', ' + lanIPs.join(', ') : ''}`);

  const ca = generateCA();
  const server = generateServerCert(ca, lanIPs);

  fs.mkdirSync(path.dirname(certPath),    { recursive: true });
  fs.mkdirSync(path.dirname(caCertPath),  { recursive: true });
  fs.writeFileSync(certPath,    server.cert.pem);
  fs.writeFileSync(keyPath,     server.keyPem, { mode: 0o600 });
  fs.writeFileSync(caCertPath,  ca.cert.pem);

  const httpsPort = process.env.HTTPS_PORT || 3443;
  console.log('✅ Certs generated and saved to certs/');
  console.log('');
  console.log('📲 To trust HTTPS on phones (re-install if you just regenerated):');
  for (const ip of lanIPs) {
    console.log(`   http://${ip}:${process.env.HTTP_PORT || process.env.PORT || 3000}/rootCA.pem  →  install on device`);
    console.log(`   https://${ip}:${httpsPort}/remote  →  mic-enabled remote`);
  }
  console.log('');
  console.log('🖥️  Host browser: accept the cert warning once, or import certs/rootCA.pem');
  console.log('   into Windows: certmgr.msc → Trusted Root Certification Authorities → Import');
  console.log('');
}
