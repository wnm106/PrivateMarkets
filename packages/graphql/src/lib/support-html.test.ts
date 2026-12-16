import { describe, expect, it } from 'vitest';
import { safeHref, sanitizeSupportHtml, supportHtmlToText } from './support-html';

describe('sanitizeSupportHtml', () => {
  it('keeps the formatting a reply uses', () => {
    const html = '<p>Open <strong>Funds</strong>, then:</p><ol><li>Pick a fund</li><li>Press <code>Save</code></li></ol>';
    expect(sanitizeSupportHtml(html)).toBe(html);
  });

  it('drops scripts, styles and frames with what is inside them', () => {
    expect(sanitizeSupportHtml('<p>a</p><script>alert(1)</script><style>p{}</style><iframe src="x">y</iframe><p>b</p>')).toBe('<p>a</p><p>b</p>');
  });

  it('drops event handlers and unknown attributes', () => {
    expect(sanitizeSupportHtml('<p onclick="x()" style="color:red" class="a">hi</p>')).toBe('<p>hi</p>');
    expect(sanitizeSupportHtml('<img src=x onerror=alert(1)>text')).toBe('text');
  });

  it('keeps the text of a tag that is not on the list', () => {
    expect(sanitizeSupportHtml('<font color="red">warm</font>')).toBe('warm');
  });

  it('allows only safe link targets and marks links', () => {
    expect(sanitizeSupportHtml('<a href="https://example.com/x?a=1&b=2">go</a>')).toBe(
      '<a href="https://example.com/x?a=1&amp;b=2" rel="noopener noreferrer" target="_blank">go</a>',
    );
    expect(sanitizeSupportHtml('<a href="javascript:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizeSupportHtml('<a href=" jav&#x61;script:alert(1)">x</a>')).toBe('<a>x</a>');
    expect(sanitizeSupportHtml('<a href="//evil.example/x">x</a>')).toBe('<a>x</a>');
    expect(sanitizeSupportHtml('<a href="data:text/html,<script>1</script>">x</a>')).toBe('<a>x</a>');
    expect(sanitizeSupportHtml('<a href="/support">x</a>')).toContain('href="/support"');
  });

  it('balances tags so a reply cannot leave one open', () => {
    expect(sanitizeSupportHtml('<ul><li>one<li>two')).toBe('<ul><li>one<li>two</li></li></ul>');
    expect(sanitizeSupportHtml('</p>stray</div>')).toBe('stray');
  });

  it('escapes text that only looks like markup', () => {
    expect(sanitizeSupportHtml('a < b && c > d')).toBe('a &lt; b &amp;&amp; c &gt; d');
    expect(sanitizeSupportHtml('5 &amp; 6')).toBe('5 &amp; 6');
  });

  it('removes comments and tags built to slip past a naive filter', () => {
    expect(sanitizeSupportHtml('a<!-- <script>x</script> -->b')).toBe('ab');
    expect(sanitizeSupportHtml('<scr<script>ipt>alert(1)</script>')).not.toMatch(/<script/i);
    expect(sanitizeSupportHtml('<p title="x" onmouseover="y">z</p>')).toBe('<p>z</p>');
  });

  it('is idempotent', () => {
    const once = sanitizeSupportHtml('<p>Hi <a href="https://a.example/?x=1&y=2">link</a> &amp; <b>bold</b></p><ul><li>a</li></ul>');
    expect(sanitizeSupportHtml(once)).toBe(once);
  });
});

describe('safeHref', () => {
  it('accepts web, mail, path and anchor targets only', () => {
    expect(safeHref('https://a.example')).toBe('https://a.example');
    expect(safeHref('mailto:x@y.example')).toBe('mailto:x@y.example');
    expect(safeHref('#top')).toBe('#top');
    expect(safeHref('ftp://a.example')).toBeNull();
    expect(safeHref('')).toBeNull();
  });
});

describe('supportHtmlToText', () => {
  it('lays blocks and lists out as plain text', () => {
    const text = supportHtmlToText('<p>Steps:</p><ol><li>One</li><li>Two</li></ol><p>See <a href="https://a.example/doc">the guide</a>.</p>');
    expect(text).toBe('Steps:\n\n\n- One\n- Two\n\nSee the guide (https://a.example/doc).'.replace('\n\n\n', '\n\n'));
  });

  it('returns no markup', () => {
    expect(supportHtmlToText('<script>x</script><b>hi</b> a &lt; b')).toBe('hi a < b');
  });
});
