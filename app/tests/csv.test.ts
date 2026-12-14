import { describe, expect, it } from 'vitest';
import { parseCsv } from '../src/features/csv';

describe('csv parser', () => {
  it('handles quotes, commas, CRLF', () => {
    expect(parseCsv('a,b\r\n"x, y","he said ""hi"""\n\n')).toEqual([['a', 'b'], ['x, y', 'he said "hi"']]);
  });
});
