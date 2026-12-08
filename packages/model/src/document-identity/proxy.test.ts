import { describe, expect, it } from 'vitest';
import { isProxiedFormOf, proxiedHosts, unproxyCandidates } from './proxy.js';

describe('proxiedHosts', () => {
  it('reads every hyphen as a dot or a hyphen, most dots first', () => {
    expect(proxiedHosts('www-nature-com')).toEqual(['www.nature.com', 'www-nature.com']);
    expect(proxiedHosts('WWW-Thieme-Connect-com')).toEqual([
      'www.thieme.connect.com',
      'www.thieme-connect.com',
      'www-thieme.connect.com',
      'www-thieme-connect.com',
    ]);
  });

  it('finds no host in a label that encodes none', () => {
    expect(proxiedHosts('www')).toEqual([]);
    expect(proxiedHosts('release-2')).toEqual([]);
    expect(proxiedHosts('-a-com')).toEqual([]);
    expect(proxiedHosts('a-b-c-d-e-f-g-h-i-com')).toEqual(['a.b.c.d.e.f.g.h.i.com']);
  });
});

describe('isProxiedFormOf', () => {
  it('knows both forms of a proxied host', () => {
    expect(isProxiedFormOf('www-thieme-connect-de.proxy.example', 'www.thieme-connect.de')).toBe(
      true,
    );
    expect(isProxiedFormOf('www.jbc.org.proxy.example', 'www.jbc.org')).toBe(true);
    expect(isProxiedFormOf('www.jbc.org', 'www.jbc.org')).toBe(false);
    expect(isProxiedFormOf('www.jbc.org', 'jbc.org')).toBe(false);
  });
});

describe('unproxyCandidates', () => {
  const proxied = 'http://www-nature-com.libproxy.lib.unc.edu:2048/articles/x?a=1#f';

  it('unproxies a URL under a listed proxy, keeping path, query and fragment', () => {
    expect(unproxyCandidates(proxied, { suffixes: ['LibProxy.lib.unc.edu'] })).toEqual([
      'https://www.nature.com/articles/x?a=1#f',
      'https://www-nature.com/articles/x?a=1#f',
    ]);
  });

  it("settles how the hyphens read by the hosts the page's links name", () => {
    const thieme = 'https://www-thieme-connect-com.libproxy.lib.unc.edu/a';
    expect(
      unproxyCandidates(thieme, {
        suffixes: ['libproxy.lib.unc.edu'],
        hosts: ['www.thieme-connect.com'],
      }),
    ).toEqual(['https://www.thieme-connect.com/a']);
    expect(unproxyCandidates(thieme, { hosts: ['www.thieme-connect.com'] })).toEqual([
      'https://www.thieme-connect.com/a',
    ]);
  });

  it('unproxies the dotted form', () => {
    const dotted = 'https://www.jbc.org.libproxy.lib.unc.edu/content/1';
    expect(unproxyCandidates(dotted, { suffixes: ['libproxy.lib.unc.edu'] })).toEqual([
      'https://www.jbc.org/content/1',
    ]);
    expect(unproxyCandidates(dotted, { hosts: ['www.jbc.org'] })).toEqual([
      'https://www.jbc.org/content/1',
    ]);
  });

  it('allows one more label under a proxy listed with a wildcard', () => {
    const suffixes = ['*.idm.oclc.org'];
    expect(
      unproxyCandidates('https://link-springer-com.ucsf.idm.oclc.org/article/1', { suffixes })[0],
    ).toBe('https://link.springer.com/article/1');
    expect(
      unproxyCandidates('https://link-springer-com.idm.oclc.org/article/1', { suffixes }),
    ).toEqual([]);
    expect(unproxyCandidates('https://ucsf.idm.oclc.org/login', { suffixes })).toEqual([]);
  });

  it('leaves a URL alone without evidence that it is proxied', () => {
    // Many ordinary labels decode to something, which is why the shape is not evidence.
    expect(proxiedHosts('my-blog')).toEqual(['my.blog']);
    expect(unproxyCandidates(proxied, {})).toEqual([]);
    expect(unproxyCandidates(proxied, { hosts: ['nature.com'] })).toEqual([]);
    expect(
      unproxyCandidates('https://my-blog.example.org/', { suffixes: ['other.example'] }),
    ).toEqual([]);
  });

  it('unproxies only web addresses', () => {
    const suffixes = ['p.example'];
    expect(unproxyCandidates('ftp://www-nature-com.p.example/x', { suffixes })).toEqual([]);
    expect(unproxyCandidates('www-nature-com.p.example/x', { suffixes })).toEqual([]);
  });
});
