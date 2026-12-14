// A runaway stream once sent two million blank lines. Feeding them all to micromark
// takes seconds. A paragraph break can stand in for them, except in literal code.
interface Gap { at: number; missing: string; padded: boolean }
export interface PackedMarkdown { text: string; gaps: Gap[] }

// Start with a line ending, never a star over leading spaces (quadratic on a long line).
// Match CRLF as a unit even when the quantifier backtracks to leave the last break.
const LONG_RUN = /(\r\n|\r(?!\n)|\n)((?:[ \t]*(?:\r\n|\r(?!\n)|\n)){62,}[ \t]*)(\r\n|\r(?!\n)|\n)/g;

export function packBlanks(source: string): PackedMarkdown {
  const gaps: Gap[] = [];
  if (source.length < 64) return { text: source, gaps };
  let removed = 0;
  const text = source.replace(LONG_RUN, (_, first: string, missing: string, last: string, offset: number) => {
    const padded = first === '\r' && last === '\n'; // keep these two separate after compaction
    gaps.push({ at: offset - removed + first.length, missing, padded });
    removed += missing.length - Number(padded);
    return first + (padded ? '\r' : '') + last;
  });
  return { text, gaps };
}

export const squeezeBlankRuns = (source: string) => packBlanks(source).text;

interface Node {
  type: string;
  children?: Node[];
  position?: { start: { offset: number; column: number }; end: { offset: number } };
  value?: string;
}

// CommonMark removes up to the opening fence's indentation (four columns for
// indented code). Tabs that span the boundary leave the remaining spaces.
function unindent(blank: string, columns: number): string {
  if (!columns) return blank;
  return blank.replace(/^[ \t]+/gm, spaces => {
    let col = 0, i = 0;
    while (col < columns && i < spaces.length) col += spaces[i++] === '\t' ? 4 - (col % 4) : 1;
    return ' '.repeat(Math.max(0, col - columns)) + spaces.slice(i);
  });
}

/** Restore only the gaps inside actual code nodes, before remark adds the
 * trailing newline. Walk source and parsed value once, by line, as indentation
 * and the opening fence are no longer part of the value. */
export function restoreCodeBlanks({ text, gaps }: PackedMarkdown) {
  return (root: Node) => {
    let next = 0;
    function visit(node: Node) {
      if (next >= gaps.length) return;
      if (node.type !== 'code' || !node.position || node.value == null) return node.children?.forEach(visit);
      const { start, end } = node.position;
      while (next < gaps.length && gaps[next].at <= start.offset) next++;
      if (next >= gaps.length || gaps[next].at >= end.offset) return;
      const fenced = text.startsWith('~~~', start.offset) || text.startsWith('```', start.offset);
      const indent = start.column - 1 + (fenced ? 0 : 4);
      const sourceBreak = /\r\n?|\n/g, valueBreak = /\r\n?|\n/g;
      sourceBreak.lastIndex = start.offset;
      if (fenced) sourceBreak.test(text);
      const parts: string[] = [];
      let prev = 0;
      while (next < gaps.length && gaps[next].at < end.offset) {
        const { at, missing, padded } = gaps[next++];
        while (sourceBreak.lastIndex < at && sourceBreak.test(text)) {
          if (!valueBreak.test(node.value)) { valueBreak.lastIndex = node.value.length; break; }
        }
        const pos = valueBreak.lastIndex;
        parts.push(node.value.slice(prev, pos), unindent(missing, indent));
        prev = pos + Number(padded && node.value[pos] === '\r');
      }
      node.value = parts.join('') + node.value.slice(prev);
    }
    visit(root);
  };
}
