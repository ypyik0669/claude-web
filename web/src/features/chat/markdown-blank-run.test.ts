import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MATH_RE, Markdown, squeezeBlankRuns } from './Markdown';

// what Markdown imports that touches browser globals or the app (as in markdown-links.test.ts)
vi.mock('@/store', () => {
  const state = { open: {}, activeId: null, settings: {} };
  return { useStore: Object.assign((sel: (s: unknown) => unknown) => sel(state), { getState: () => state }) };
});
vi.mock('@/store/paneContext', () => ({ usePaneCtx: () => null }));
vi.mock('@/desktop', () => ({ desktop: null }));
vi.mock('@/features/remote-guard', () => ({ blockRemoteOpen: () => false }));
vi.mock('@/ws/client', () => ({ ws: { request: async () => null }, authToken: () => null }));
vi.mock('@/features/workbench/commands', () => ({ runCommand: () => {} }));
vi.mock('@/features/composer/fill', () => ({ fillComposer: () => {} }));
vi.mock('./CodeBlock', () => ({ CodeBlock: () => null }));
vi.mock('@/features/workbench/right-panel', () => ({ openInBrowser: () => {} }));

// 2026-12-07: a proxied model replied with 2 million "\n"; opening that conversation hung the renderer for good
describe('a reply that is a huge run of blank lines', () => {
  const huge = 'a\n' + '\n'.repeat(2_000_000) + 'b';

  it('the math check is linear', () => {
    const t = performance.now();
    expect(MATH_RE.test(huge)).toBe(false);
    expect(performance.now() - t).toBeLessThan(200);
    expect(MATH_RE.test('x\n  $a+b$  \ny')).toBe(true);
  });

  it('renders at once, as the two paragraphs it shows', () => {
    const t = performance.now();
    const html = renderToStaticMarkup(createElement(Markdown, { text: huge }));
    expect(performance.now() - t).toBeLessThan(1500);
    expect(html).toContain('<p>a</p>');
    expect(html).toContain('<p>b</p>');
  });

  it('short runs and code are left alone', () => {
    const s = 'a\n\n\n\nb\n```\nx\n\n\ny\n```';
    expect(squeezeBlankRuns(s)).toBe(s);
    expect(squeezeBlankRuns('a\n' + ' \n'.repeat(100) + 'b')).toBe('a\n\nb');
  });
});
