import { describe, expect, it } from 'vitest';
import { deriveDocumentUris, rankDocumentUris, resolveLink, preferredAddress } from './identity.js';

describe('deriveDocumentUris', () => {
  it('collects every identifier a page reports, normalized, in precedence order', () => {
    const uris = deriveDocumentUris({
      url: 'http://journal.example/article/42?utm_campaign=x',
      canonical: '/article/42',
      ogUrl: 'https://journal.example/article/42',
      shortlink: 'https://jrnl.ex/a42',
      doi: '10.1000/J.42',
      dcIdentifiers: ['10.1000/j.42', 'art-42'],
      dcRelationIsPartOf: 'urn:issn:0000-0001',
      pdfUrl: 'https://journal.example/article/42.pdf',
    });
    expect(uris).toEqual([
      {
        uri: 'http://journal.example/article/42?utm_campaign=x',
        normalized: 'https://journal.example/article/42',
        relation: 'self',
      },
      { uri: '10.1000/J.42', normalized: 'doi:10.1000/j.42', relation: 'doi' },
      {
        uri: '10.1000/j.42',
        normalized: 'urn:x-dc:urn%3Aissn%3A0000-0001/10.1000%2Fj.42',
        relation: 'dc_identifier',
      },
      {
        uri: 'art-42',
        normalized: 'urn:x-dc:urn%3Aissn%3A0000-0001/art-42',
        relation: 'dc_identifier',
      },
      { uri: 'https://jrnl.ex/a42', normalized: 'https://jrnl.ex/a42', relation: 'shortlink' },
      {
        uri: 'https://journal.example/article/42.pdf',
        normalized: 'https://journal.example/article/42.pdf',
        relation: 'pdf_url',
      },
    ]);
  });

  it('identifies a PDF by its fingerprint first', () => {
    const uris = deriveDocumentUris({
      url: 'https://files.example/paper.pdf',
      pdfFingerprint: 'ABC123',
    });
    expect(uris.map((u) => [u.relation, u.normalized])).toEqual([
      ['self', 'https://files.example/paper.pdf'],
      ['pdf_fingerprint', 'urn:x-pdf:abc123'],
    ]);
  });

  it('ignores canonical links to a site root, non-http links and unparseable links', () => {
    const uris = deriveDocumentUris({
      url: 'https://blog.example/post/1',
      canonical: 'https://blog.example/',
      ogUrl: 'ftp://blog.example/post/1',
      shortlink: 'http://[bad',
    });
    expect(uris.map((u) => u.relation)).toEqual(['self']);
  });

  it('keeps the first relation when two sources agree', () => {
    const uris = deriveDocumentUris({
      url: 'https://a.example/p',
      canonical: 'https://a.example/p',
      ogUrl: 'https://a.example/p?utm_source=feed',
    });
    expect(uris).toHaveLength(1);
    expect(uris[0]?.relation).toBe('self');
  });

  it('accepts a page whose own URL is not identifiable only through its other identifiers', () => {
    const uris = deriveDocumentUris({ url: 'about:blank', doi: '10.1000/x' });
    expect(uris.map((u) => u.relation)).toEqual(['doi']);
  });
});

describe('resolveLink', () => {
  it('resolves relative links against the page', () => {
    expect(resolveLink('../b?x=1#f', 'https://h.example/a/c/')).toBe('https://h.example/a/b?x=1');
  });
  it('returns null for empty input', () => {
    expect(resolveLink(undefined, 'https://h.example/')).toBeNull();
    expect(resolveLink(' ', 'https://h.example/')).toBeNull();
  });
});

describe('rankDocumentUris', () => {
  it('keeps the most trusted relation for a shared normalized URI, in trust order', () => {
    const ranked = rankDocumentUris([
      { uri: 'https://a.test/s', normalized: 'https://a.test/s', relation: 'shortlink' },
      { uri: 'https://a.test/x', normalized: 'https://a.test/x', relation: 'og_url' },
      { uri: 'https://a.test/x/', normalized: 'https://a.test/x', relation: 'canonical' },
    ]);
    expect(ranked.map((u) => u.relation)).toEqual(['canonical', 'shortlink']);
  });
});

describe('preferredAddress', () => {
  const proxied = 'https://www-nature-com.libproxy.lib.unc.edu/articles/s41431-020-0571-6';
  const direct = 'https://www.nature.com/articles/s41431-020-0571-6';
  const pmc = 'https://pmc.ncbi.nlm.nih.gov/articles/PMC7253452/';

  it('prefers an open repository to the publisher, whichever was recorded first', () => {
    expect(
      preferredAddress([
        { uri: proxied, relation: 'self' },
        { uri: direct, relation: 'unproxied' },
        { uri: '10.1038/s41431-020-0571-6', relation: 'doi' },
        { uri: pmc, relation: 'self' },
      ]),
    ).toBe(pmc);
    expect(
      preferredAddress([
        { uri: 'https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7253452/', relation: 'self' },
      ]),
    ).toBe('https://www.ncbi.nlm.nih.gov/pmc/articles/PMC7253452/');
  });

  it('prefers the unproxied address to the proxied one it came from', () => {
    expect(
      preferredAddress([
        { uri: proxied, relation: 'self' },
        { uri: direct, relation: 'unproxied' },
      ]),
    ).toBe(direct);
  });

  it('prefers the DOI to a proxied address, and the publisher to the DOI', () => {
    const doi = { uri: '10.1038/S41431-020-0571-6', relation: 'doi' } as const;
    expect(
      preferredAddress([
        { uri: proxied, relation: 'self' },
        { uri: 'https://www.nature.com/other', relation: 'unproxied' },
        doi,
      ]),
    ).toBe('https://www.nature.com/other');
    expect(preferredAddress([{ uri: direct + '?x', relation: 'self' }, doi])).toBe(direct + '?x');
    expect(preferredAddress([doi])).toBe('https://doi.org/10.1038/s41431-020-0571-6');
    expect(preferredAddress([{ uri: '10.1002/(SICI)1097?a#b<1::AID>3.0', relation: 'doi' }])).toBe(
      'https://doi.org/10.1002/(sici)1097%3Fa%23b%3C1%3A%3Aaid%3E3.0',
    );
  });

  it('knows a proxied address by any link on the host it encodes', () => {
    expect(
      preferredAddress([
        { uri: proxied, relation: 'self' },
        { uri: 'https://www.nature.com/articles/s41431-020-0571-6.pdf', relation: 'pdf_url' },
      ]),
    ).toBe('https://www.nature.com/articles/s41431-020-0571-6.pdf');
  });

  it('knows a proxied address whose host keeps a hyphen, and one in the dotted form', () => {
    expect(
      preferredAddress([
        { uri: 'https://www-thieme-connect-de.libproxy.lib.unc.edu/a', relation: 'self' },
        { uri: 'https://www.jbc.org.libproxy.lib.unc.edu/b', relation: 'self' },
        { uri: 'https://www.thieme-connect.de/a', relation: 'og_url' },
        { uri: 'https://www.jbc.org/b', relation: 'og_url' },
      ]),
    ).toBe('https://www.thieme-connect.de/a');
  });

  it('prefers the DOI to an address under a listed proxy, whatever else is held', () => {
    const links = [
      { uri: proxied, relation: 'self' },
      { uri: '10.1038/s41431-020-0571-6', relation: 'doi' },
    ] as const;
    expect(preferredAddress(links)).toBe(proxied);
    expect(preferredAddress(links, ['libproxy.lib.unc.edu'])).toBe(
      'https://doi.org/10.1038/s41431-020-0571-6',
    );
    expect(preferredAddress([links[0]], ['libproxy.lib.unc.edu'])).toBe(proxied);
  });

  it('falls back to the proxied address when it is the only one', () => {
    expect(preferredAddress([{ uri: proxied, relation: 'self' }])).toBe(proxied);
  });

  it('prefers the canonical link to the page URL, then the oldest', () => {
    expect(
      preferredAddress([
        { uri: 'http://journal.example/42?a', relation: 'self' },
        { uri: 'https://journal.example/42?b', relation: 'self' },
        { uri: 'https://journal.example/42', relation: 'canonical' },
      ]),
    ).toBe('https://journal.example/42');
    expect(
      preferredAddress([
        { uri: 'https://journal.example/42.pdf', relation: 'pdf_url' },
        { uri: 'http://journal.example/42?a', relation: 'self' },
        { uri: 'https://journal.example/42?b', relation: 'self' },
      ]),
    ).toBe('http://journal.example/42?a');
  });

  it('finds none among identifiers that are not web addresses', () => {
    expect(
      preferredAddress([
        { uri: '/article/42', relation: 'canonical' },
        { uri: 'urn:x-pdf:abc', relation: 'pdf_fingerprint' },
        { uri: 'javascript:alert(1)', relation: 'self' },
        { uri: '//journal.example/42', relation: 'og_url' },
        { uri: 'not a doi', relation: 'doi' },
      ]),
    ).toBe(undefined);
  });
});
