import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ReactMarkdown from 'react-markdown';
import { Markdown } from './Markdown';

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
vi.mock('./Fold', () => ({ reducedMotion: () => true }));
const blocks: { code: string; streaming: boolean }[] = [];
vi.mock('./CodeBlock', () => ({ CodeBlock: (props: typeof blocks[number]) => { blocks.push(props); return null; } }));
vi.mock('@/features/workbench/right-panel', () => ({ openInBrowser: () => {} }));

function render(text: string, streaming = false) {
  blocks.length = 0;
  renderToStaticMarkup(createElement(Markdown, { text, streaming }));
  return blocks.map(b => b.code);
}

function reference(source: string) {
  const expected: string[] = [];
  renderToStaticMarkup(createElement(ReactMarkdown, { children: source, components: {
    pre: ({ children }) => {
      expected.push((children as { props: { children?: string } }).props.children ?? '');
      return null;
    },
  } }));
  return expected;
}

describe('the text copied or run from Markdown code', () => {
  const gap = '\n'.repeat(80);
  const spaces = '   \n \n\t \n'.repeat(25);
  it.each([
    ['backticks', '```python\nx' + gap + ' y' + gap + 'z\n```'],
    ['trailing and leading blanks', '~~~' + gap + ' a' + gap + '~~~'],
    ['only blanks', '~~~' + gap + '~~~'],
    ['unterminated fence', '~~~text\nx' + gap],
    ['an open block starting at EOF', '~~~text' + gap],
    ['surrounded by prose', '👋' + gap + '~~~\na\n' + spaces + ' b\n~~~' + gap + 'end'],
    ['CRLF with trailing spaces', '~~~sql\r\na  \r\n' + ' \r\n'.repeat(74) + 'b\r\n~~~'],
    ['mixed endings', '~~~\rx\r' + '\r\n'.repeat(80) + '\ny\n~~~'],
    ['two blocks', '~~~\na' + gap + 'b\n~~~' + gap + '```\nc' + gap + 'd\n```'],
    ['spaces under a fence', '  ~~~\na\n' + spaces + 'b\n  ~~~'],
    ['fence in a list', '- ~~~\n  a\n' + spaces + '  b\n  ~~~'],
    ['indented code', '    a\n' + spaces + '    b'],
    ['indented in a list', '- here\n\n      x\n' + spaces + '      y'],
    ['long nested backticks', '````markdown\n```\n' + spaces + '```\n````'],
  ])('%s matches unabridged react-markdown', (_, source) => {
    expect(render(source)).toEqual(reference(source));
  });

  it('retains a two-million-line literal without passing all the lines to the parser', () => {
    const huge = '\n'.repeat(2_000_000);
    const body = 'data = """a' + huge + 'b"""';
    expect(render('text' + huge + '~~~python\n' + body, true)).toEqual([body + '\n']);
    expect(blocks[0].streaming).toBe(true);
    expect(render('~~~python\n' + body + '\n~~~')).toEqual([body + '\n']);
    expect(blocks[0].streaming).toBe(false);
  });

  it('distinguishes a finished block from the one currently arriving', () => {
    render('~~~sh\necho done\n~~~\n\n' + 'a'.repeat(2048) + '\n\n~~~sh\necho', true);
    expect(blocks.map(b => b.streaming)).toEqual([false, true]);
  });
});
