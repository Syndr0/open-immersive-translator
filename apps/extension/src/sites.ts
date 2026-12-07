/**
 * Per-site picking rules, for pages whose chrome the generic paragraph scan
 * cannot tell from prose. A rule matches exact host names; its `skip`
 * selectors are never translated, like `translate="no"`. Each rule has a
 * regression fixture under tests/e2e/fixtures.
 */
interface SiteRule { hosts: string[]; skip: string[] }

const RULES: SiteRule[] = [{
  // Usernames (#me is the signed-in user's own, in the top bar), the story's
  // "points by … | hide | past" line and (site) label, each comment's reply
  // link and the parts of its "user 6 hours ago | parent | next [–]" header.
  // The header's "on: <story title>" (/newcomments, /threads, a comment's own
  // page) is prose and stays translated, so the rule skips the header's other
  // children rather than the header.
  hosts: ['news.ycombinator.com'],
  skip: ['.hnuser', '#me', '.subtext', '.sitebit', '.comhead > :not(.navs):not(.onstory)', '.navs > :not(.onstory)', '.reply'],
}];

/** Selectors this host never translates, joined for `closest()`; empty on other sites. */
export function siteSkipSelector(hostname: string): string {
  const host = hostname.toLowerCase().replace(/\.$/, '');
  return RULES.filter(rule => rule.hosts.includes(host)).flatMap(rule => rule.skip).join(',');
}
