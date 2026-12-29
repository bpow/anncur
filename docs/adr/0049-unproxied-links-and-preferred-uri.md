# 0049. A proxied page also identifies its unproxied address, and the server names each document's preferred link

**Status:** Proposed

**Date:** 2026-12-08

## Context

Curators often read paywalled articles through an institutional proxy. EZproxy in its hostname form serves `https://www.nature.com/articles/x` as `https://www-nature-com.libproxy.lib.unc.edu/articles/x`: in the publisher's host dots become hyphens, and the proxy's own host is appended. Document identity (ADR 0014) treats that host like any other. Two things follow.

- A proxied page joins the document of the publisher's page only when the two share an identifier such as a DOI. A proxied page that reports none becomes a document of its own.
- Nothing chooses which of a document's URIs to show. The site links to the first web address in the order the URIs were recorded (`webAddress`), and the suggestion batch list uses a second rule of its own: the page's own URL first, then the oldest, put into an `href` as stored. A document first annotated through a proxy is therefore linked through that proxy for everyone, although the link is a login page to anyone outside the institution, it names the annotator's institution, and the document may have an open copy (the case that prompted this: an article whose document also holds its PubMed Central address).

Options considered for recognising proxies:

- **Fold unproxying into `canonicalizeUri`**, so that the proxied and the direct URL have one lookup key. This needs no metadata from the page, but it changes a rule that clients and the server must apply alike, existing rows would have to be re-normalized with every collision becoming a merge, and a wrong guess cannot be told from a right one afterwards.
- **Record the unproxied address as a further link of the document.** Additive: the proxied URL keeps its own key, the new row says how it was learned and from which page, and an address that already belongs to another document goes through the conflict log like any other link.

Options considered for telling a proxy host from any host with a hyphenated first label:

- **A list of proxy hosts kept by the operator.** Exact, and needs an entry per institution.
- **The shape of the name alone** (`proxy` or `ezp` among the labels). No upkeep, and anyone can register such a name.
- **Agreement with the page's own links**: the decoded host is the host of the page's `rel=canonical` or `og:url`.

## Decision

Recognising a proxied page:

- `@anncur/model` gains a function that reads a hostname in EZproxy's form. Dots become hyphens and hyphens stay as they are, so the encoding does not say which is which: `www-thieme-connect-com` is `www.thieme-connect.com`. The function returns every reading that is a host name, the one with most dots first. The older form, `www.jbc.org.<proxy host>`, is read as it stands.
- The server derives an unproxied address for a page's own URL in two cases. The host is under a listed proxy; or it encodes the host of the page's reported `canonical` or `og:url` link. The second case needs no configuration and gives a page no power it lacks: it may already attach itself to any URL on that host by reporting it as canonical.
- The listed proxies are a built-in list plus those of the new `PROXY_SUFFIXES` setting, which adds to it. The built-in list is `*.idm.oclc.org` (OCLC's hosted EZproxy, one label per institution) and the nine institutional proxies found in the curated data so far. `*.` before a host allows one further label.
- Among several readings, the server takes the one whose host the page's own links name, else the first whose host some page has reported, else the one with most dots. Addresses the server derived are not counted as reported, so that a wrong guess does not confirm itself.
- The same is done for the page's `canonical`, `og_url`, `shortlink` and `pdf_url` links, since a proxy may rewrite those too, on the same evidence: a link under a listed proxy, or one whose host encodes a host the page's `canonical` or `og:url` link names. A link the guards of ADR 0014 discard (a site root, say) is neither unproxied nor evidence.
- The unproxied address is the same URL with the decoded host, over `https`. It is stored in `document_uris` with the new relation `unproxied` and the proxied page as claimant, and takes part in lookup like any other link (document-identity.md, section 5). A proxied page that is new therefore joins the document its unproxied address already identifies; when the two already belong to different documents, the conflict is logged and nothing is merged (section 6).
- In the precedence of relations, `unproxied` follows `canonical`: where the page's canonical link and the derived address are the same URI, it is recorded as `canonical`.
- Clients are unchanged: they report links as found, and only the server derives. Targets keep the `source` the client sent.
- A page reached only as an annotation's target source, never registered, has no links to agree with; its unproxied address is derived when its proxy is listed.
- A client that sends a link with the relation `unproxied` is ignored: only the server derives it.
- Existing rows are covered by a command, `document:unproxy`, that records the unproxied address of every stored URI under a listed suffix on the same document. An address that another document holds is printed with both documents' ids, for `document:merge --documents`. It merges nothing itself.

Choosing the link to show:

- One function in `@anncur/model` ranks a document's URIs and returns the preferred web address, or nothing when the document has none:
  1. an address on a host from a fixed list of open repositories (PubMed Central, Europe PMC, bioRxiv, medRxiv, arXiv);
  2. the publisher's own address: `canonical`, then `unproxied`, then `self`, then the other link relations;
  3. `https://doi.org/<name>`, built from a `doi` link;
  4. proxied addresses: a URI under a listed proxy, or one whose host encodes the host of another of the document's URIs. The second holds without the list, and the first where the publisher's address belongs to another document, so that the DOI still comes before the proxy.

  Within a rank the oldest wins.
- The server computes this when it reads a document and returns it as `Document.preferred`. Nothing is stored, so the ranking can change without a migration. `SuggestionBatchSummary.documentUri` takes the same value, replacing its own ordering, and falls back to the oldest URI when none is a web address. The site uses `preferred`, and `webAddress` is removed.
- `Document.uris` keeps every URI, the proxied ones included, in the order recorded.

## Consequences

- An article reached through a listed proxy, or through any EZproxy that leaves the canonical link alone, is the same document as the publisher's page even when the page reports no DOI.
- Links to a document lead to an open copy when one is known, and to the proxy only when nothing else is.
- `openapi.yaml` gains the `unproxied` value of the link relation and the `preferred` property of `Document`. Both are additions; a client that rejects relation values it does not know would need updating.
- `document_uris.relation` has a check constraint, so the new relation needs a migration.
- A proxy that rewrites the canonical link is recognised only once it is listed. Proxied links recorded before then get their addresses when `document:unproxy` is run.
- A guessed reading can be wrong: a publisher whose host has a hyphen, first seen through a proxy that rewrites its links and never reported directly, is recorded with a dot there, and that address leads nowhere. In the curated data so far every such host was also known directly. Nothing corrects a wrong guess later.
- Institutions' proxy hosts are in the source. A deployment cannot remove one, only add.
- The open-repository list and the proxy list need occasional maintenance, like the tracking-parameter list.
- Disclosure by origin (ADR 0025) is unchanged: annotations made on a proxy's origin are another origin's annotations to the publisher's page, and the reverse. Public ones highlight; the rest need the user's click per site. Treating a listed proxy as its publisher's origin is left for a later decision.
- Not covered: EZproxy's `login?url=` links, proxying by port, the OpenAthens redirector, `translate.goog`, and archive copies. They fit the same shape (recognise, unwrap, record as `unproxied`) and can be added one at a time. Reopening a document through the reader's own library proxy is likewise left for later.

## References

- [Document identity](../document-identity.md), sections 3 to 6
- ADR 0014, ADR 0025, ADR 0040
- [EZproxy: proxy by hostname](https://help.oclc.org/Library_Management/EZproxy/EZproxy_configuration/Proxy_by_hostname)
