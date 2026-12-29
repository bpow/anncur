/**
 * Institutional proxies (ADR 0049). EZproxy's "proxy by hostname" serves
 * `www.nature.com` as `www-nature-com.<proxy host>`, or in its older form as
 * `www.nature.com.<proxy host>`.
 */

const LABEL = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function isHostName(host: string): boolean {
  const labels = host.split('.');
  return (
    labels.length >= 2 &&
    labels.every((l) => LABEL.test(l)) &&
    /^[a-z]{2,}$/.test(labels.at(-1) as string)
  );
}

/** Beyond this many hyphens only the all-dots reading is tried. */
const MAX_HYPHENS = 8;

/**
 * The hosts a proxied host's first label may encode, likeliest first: the
 * reading with most dots. Dots become hyphens and hyphens stay as they are, so
 * `www-thieme-connect-com` is `www.thieme-connect.com` as readily as
 * `www.thieme.connect.com`: every hyphen reads either way.
 */
export function proxiedHosts(label: string): string[] {
  const parts = label.toLowerCase().split('-');
  const hyphens = parts.length - 1;
  if (hyphens === 0) return [];
  const readings: { host: string; dots: number }[] = [];
  const all = (1 << hyphens) - 1;
  for (let mask = all; mask >= (hyphens > MAX_HYPHENS ? all : 0); mask--) {
    let host = parts[0] as string;
    let dots = 0;
    for (let i = 0; i < hyphens; i++) {
      const dot = (mask & (1 << i)) !== 0;
      if (dot) dots += 1;
      host += (dot ? '.' : '-') + (parts[i + 1] as string);
    }
    if (isHostName(host)) readings.push({ host, dots });
  }
  // Among readings with as many dots, hyphens are likelier in the domain than before it.
  return readings
    .sort((a, b) => b.dots - a.dots || b.host.indexOf('-') - a.host.indexOf('-'))
    .map((r) => r.host);
}

/** Whether `host` is `other` behind a proxy, in either form. */
export function isProxiedFormOf(host: string, other: string): boolean {
  if (host === other) return false;
  return host.startsWith(`${other}.`) || proxiedHosts(host.split('.')[0] as string).includes(other);
}

export interface ProxyEvidence {
  /**
   * Hosts of proxies the operator listed; a page under one is proxied.
   * `*.idm.oclc.org` allows one more label, for proxies hosted per institution.
   */
  suffixes?: readonly string[];
  /** Hosts the page's own links name; a page whose host encodes one is proxied. */
  hosts?: readonly string[];
}

/** What precedes a listed proxy host in `host`, or null when it is not under one. */
function underProxy(host: string, suffixes: readonly string[]): string | null {
  for (const listed of suffixes) {
    const suffix = listed.toLowerCase();
    const wild = suffix.startsWith('*.');
    const base = wild ? suffix.slice(2) : suffix;
    if (!host.endsWith(`.${base}`)) continue;
    let before = host.slice(0, -(base.length + 1));
    if (wild) {
      const dot = before.lastIndexOf('.');
      if (dot < 0) continue;
      before = before.slice(0, dot);
    }
    if (before !== '') return before;
  }
  return null;
}

/** Whether `host` is some site as a listed proxy serves it. */
export function isUnderProxy(host: string, suffixes: readonly string[]): boolean {
  const before = underProxy(host.toLowerCase(), suffixes);
  return before !== null && proxiedReadings(before).length > 0;
}

/** The hosts that what precedes a proxy's host may stand for: one in the dotted form. */
function proxiedReadings(before: string): string[] {
  return before.includes('.') ? (isHostName(before) ? [before] : []) : proxiedHosts(before);
}

/**
 * The addresses a proxied URL may stand for, likeliest first, or none when
 * the evidence does not show it to be proxied. The shape of the host alone
 * is never enough: any hyphenated first label would decode to something.
 * More than one is returned when the page's links do not settle how the
 * hyphens read; the caller picks by what else it knows.
 */
export function unproxyCandidates(input: string, evidence: ProxyEvidence): string[] {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    return [];
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return [];
  const host = url.hostname.toLowerCase();
  const named = (evidence.hosts ?? []).map((h) => h.toLowerCase());
  const before = underProxy(host, evidence.suffixes ?? []);
  let hosts: string[];
  if (before !== null) {
    hosts = proxiedReadings(before);
    const agreed = hosts.filter((h) => named.includes(h));
    if (agreed.length > 0) hosts = agreed;
  } else {
    hosts = named.filter((h) => isProxiedFormOf(host, h));
  }
  return hosts.map((h) => {
    const address = new URL(url.href);
    address.protocol = 'https:';
    address.hostname = h;
    // The port and any credentials are the proxy's.
    address.port = '';
    address.username = '';
    address.password = '';
    return address.href;
  });
}
