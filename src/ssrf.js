// Shared anti-SSRF URL/IP validation (pure, dependency-free: Node +
// browser). Used by outbound webhooks (src/webhooks.js, which adds
// DNS-answer validation + IP pinning) and federation SEP-2 lookups
// (src/provider.js, which cannot import the Node-only webhook module
// without breaking the browser bundle).
//
// Synchronous part only: https, no embedded credentials/fragment,
// allowlisted ports, public DNS name or public unicast IP literal.
// DNS answers can still rebind after this check; callers that can
// pin (webhooks) validate every answer and connect to the pinned IP.
// Callers that go through fetch (federation) must refuse redirects
// and treat DNS-level rebinding as a host responsibility.

function ipv4Octets(ip) {
  const parts = String(ip).split(".");
  if (parts.length !== 4) return null;
  // Strict dotted-quad: no leading zeros (octal ambiguity in some
  // resolvers), no shorthand forms.
  const octets = parts.map((p) =>
    /^(0|[1-9]\d{0,2})$/.test(p) ? Number(p) : NaN);
  return octets.every((n) => Number.isInteger(n) && n >= 0 && n <= 255)
    ? octets : null;
}
function isPublicIpv4(o) {
  const [a, b, c] = o;
  if (a === 0 || a === 10 || a === 127) return false;      // this-host, RFC1918, loopback
  if (a === 169 && b === 254) return false;                // link-local + cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false;       // RFC1918
  if (a === 192 && b === 168) return false;                // RFC1918
  if (a === 100 && b >= 64 && b <= 127) return false;      // CGNAT 100.64/10
  if (a === 192 && b === 0 && c === 0) return false;       // 192.0.0/24 special
  if (a === 192 && b === 0 && c === 2) return false;       // TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return false;    // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false;     // TEST-NET-3
  if (a === 198 && (b === 18 || b === 19)) return false;   // benchmarking 198.18/15
  if (a === 192 && b === 88 && c === 99) return false;     // 6to4 relay anycast (deprecated)
  if (a >= 224) return false;                              // multicast + reserved + broadcast
  return true;
}
// Expand an IPv6 literal to 8 hextets, or null. Handles "::" and a
// trailing embedded IPv4 (already normalized away by URL parsing for
// URL hosts, but DNS answers / direct calls may carry it). Zone ids
// (%eth0) are refused: they only make sense for link-local scope.
function ipv6Hextets(ip) {
  const raw = String(ip);
  if (raw.includes("%")) return null;
  let s = raw.toLowerCase();
  const v4 = /(\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3})$/.exec(s);
  if (v4) {
    const o = ipv4Octets(v4[1]);
    if (!o) return null;
    s = s.slice(0, -v4[1].length) +
      ((o[0] << 8) | o[1]).toString(16) + ":" + ((o[2] << 8) | o[3]).toString(16);
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const parse = (part) => part === "" ? []
    : part.split(":").map((h) => (/^[0-9a-f]{1,4}$/.test(h) ? parseInt(h, 16) : NaN));
  let groups;
  if (halves.length === 2) {
    const left = parse(halves[0]), right = parse(halves[1]);
    if (left.length + right.length > 7) return null;
    groups = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  } else groups = parse(s);
  return groups.length === 8 && groups.every((n) => Number.isInteger(n))
    ? groups : null;
}
const embeddedV4 = (hi, lo) => [hi >> 8, hi & 0xff, lo >> 8, lo & 0xff];
function isPublicIpv6(g) {
  const [a, b, c, d, e, f, h, i] = g;
  if (g.every((n) => n === 0)) return false;                       // :: unspecified
  if (g.slice(0, 7).every((n) => n === 0) && i === 1) return false; // ::1 loopback
  if ((a & 0xffc0) === 0xfe80) return false;                       // fe80::/10 link-local
  if ((a & 0xfe00) === 0xfc00) return false;                       // fc00::/7 unique-local
  if ((a & 0xff00) === 0xff00) return false;                       // ff00::/8 multicast
  if (a === 0x2001 && b === 0x0db8) return false;                  // documentation
  if (a === 0x0100 && (b & 0xffc0) === 0) return false;            // 100::/64 discard-only
  if (a === 0x2001 && b === 0x0000) return false;                  // Teredo (embeds IPv4)
  if (a === 0x2001 && b === 0x0002) return false;                  // benchmarking 2001:2::/48
  if (a === 0x2001 && b === 0x0003) return false;                  // AMT 2001:3::/32
  if (a === 0x2001 && b === 0x0004 && c === 0x0112) return false;  // AS112 2001:4:112::/48
  // ORCHIDv1 2001:10::/28, ORCHIDv2 2001:20::/28, DETs 2001:30::/28:
  // cryptographic / non-routable identifiers, never public endpoints.
  if (a === 0x2001 && [0x0010, 0x0020, 0x0030].includes(b & 0xfff0))
    return false;
  if (a === 0x2620 && b === 0x004f && c === 0x8000) return false;  // AS112 direct delegation
  if (a === 0x5f00) return false;                                  // SRv6 SIDs 5f00::/16
  // IPv4-mapped ::ffff:a.b.c.d and IPv4-compatible ::a.b.c.d
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0 &&
      (f === 0xffff || f === 0))
    return isPublicIpv4(embeddedV4(h, i));
  // IPv4-translated ::ffff:0:a.b.c.d (RFC 2765, ::ffff:0:0/96): the
  // embedded IPv4 decides, exactly like the mapped form. Checking
  // only the mapped form let ::ffff:0:7f00:1 (127.0.0.1) through.
  if (a === 0 && b === 0 && c === 0 && d === 0 && e === 0xffff && f === 0)
    return isPublicIpv4(embeddedV4(h, i));
  if (a === 0x0064 && b === 0xff9b)                                // NAT64 well-known/local-use
    return c === 0 && d === 0 && e === 0 && f === 0
      ? isPublicIpv4(embeddedV4(h, i)) : false;
  if (a === 0x2002) return isPublicIpv4(embeddedV4(b, c));         // 6to4 embeds relay IPv4
  return true;
}
/** 4, 6, or 0 when `ip` is not an IP literal. */
export function ipLiteralKind(ip) {
  const s = String(ip ?? "");
  if (ipv4Octets(s)) return 4;
  if (s.includes(":") && ipv6Hextets(s)) return 6;
  return 0;
}
/** True only for a public unicast IP literal (v4 or v6). */
export function isPublicIp(ip) {
  const kind = ipLiteralKind(ip);
  if (kind === 4) return isPublicIpv4(ipv4Octets(ip));
  if (kind === 6) return isPublicIpv6(ipv6Hextets(ip));
  return false;
}

export const BLOCKED_HOST_SUFFIXES = [".local", ".internal", ".intranet",
  ".corp", ".home", ".lan", ".localhost", ".invalid", ".test",
  ".example", ".onion"];

/**
 * Validate an outbound https URL against SSRF spellings. Returns
 * { ok, problems, url, host, port, ipLiteral }. `allowedHosts`
 * (exact hostnames, host config) and `allowedPorts` (default [443])
 * further restrict endpoints; `allowHttp` exists only for explicit
 * host opt-in (federation dev servers) and still requires a public
 * host. Note: the URL parser normalizes exotic IPv4 spellings
 * (0x7f.1, 2130706433, 0177.0.0.1) to dotted-quad before we see
 * them, so those cannot smuggle a private address past the check.
 */
export function validatePublicHttpsUrl(raw, { allowedHosts = null,
    allowedPorts = [443], allowHttp = false, label = "url" } = {}) {
  const problems = [];
  let url = null;
  try { url = new URL(String(raw ?? "")); }
  catch { return { ok: false, problems: [`${label} is not a valid URL`], url: null }; }
  if (url.protocol !== "https:" && !(allowHttp && url.protocol === "http:"))
    problems.push(`${label} must use https`);
  if (url.username || url.password)
    problems.push(`${label} must not embed credentials`);
  if (url.hash) problems.push(`${label} must not carry a fragment`);
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  const defaultPort = url.protocol === "http:" ? 80 : 443;
  const port = url.port === "" ? defaultPort : Number(url.port);
  if (!allowedPorts.includes(port))
    problems.push(`${label} port ${port} is not allowed (host allowlist: ${allowedPorts.join(", ")})`);
  const ipKind = ipLiteralKind(host);
  if (ipKind) {
    if (!isPublicIp(host))
      problems.push(`${label} host is a non-public IP address (loopback/private/link-local/metadata/reserved refused)`);
  } else {
    const labels = host.split(".");
    if (!host || host === "localhost" || host.endsWith(".localhost") ||
        labels.length < 2 || host.length > 253 || host.endsWith(".") ||
        BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s)) ||
        labels.some((l) => !/^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(l) ||
          l.length > 63) ||
        /^\d+$/.test(labels[labels.length - 1]))
      problems.push(`${label} host is not a public DNS name`);
  }
  if (allowedHosts !== null) {
    const allowed = allowedHosts.map((h) =>
      String(h).toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, ""));
    if (!allowed.includes(host))
      problems.push(`${label} host is not on the host-configured allowlist`);
  }
  return { ok: problems.length === 0, problems,
    url: problems.length === 0 ? url : null, host, port,
    ipLiteral: ipKind !== 0 };
}
