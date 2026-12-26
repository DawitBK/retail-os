import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { qrCode, qrPath } from './qr';

const draw = (text: string) => qrCode(text).map((row) => row.map((d) => (d ? '#' : '.')).join(''));

// Every length from 1 to 858 characters was read back with a separate decoder when this was written. These
// hold on to that result.
describe('qrCode', () => {
  it('draws the smallest one as it was read back', () => {
    expect(draw('HELLO')).toEqual([
      '#######.#.###.#######',
      '#.....#...##..#.....#',
      '#.###.#.##.#..#.###.#',
      '#.###.#.##..#.#.###.#',
      '#.###.#.#..#..#.###.#',
      '#.....#..####.#.....#',
      '#######.#.#.#.#######',
      '...........##........',
      '####..#.######..###.#',
      '##.#.#.##..####..##..',
      '..#.###....#.......##',
      '##.#.#..##.#..####.#.',
      '#..####.#...#..#..#.#',
      '........#..#..#...#.#',
      '#######....##..#.....',
      '#.....#..##....#####.',
      '#.###.#...#.######.##',
      '#.###.#.##.#..#.####.',
      '#.###.#.#...#.##..#..',
      '#.....#.#....#.##...#',
      '#######.##...#.#.....',
    ]);
  });

  it.each([
    ['two blocks', 150, 45, 'fd27081f657c7019'],
    ['blocks of two lengths and a longer count', 260, 57, '99a1b66565631957'],
    ['the largest', 858, 97, '9ecc8fe3eb22fce2'],
  ])('%s', (_name, length, size, hash) => {
    const text = Array.from({ length }, (_, i) =>
      String.fromCharCode(33 + ((i * 7 + length * 13) % 90)),
    ).join('');
    const rows = draw(text);
    expect(rows).toHaveLength(size);
    expect(createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 16)).toBe(hash);
  });

  it('refuses what does not fit instead of drawing something unreadable', () => {
    expect(() => qrCode('x'.repeat(859))).toThrow('Too long');
  });

  it('becomes one path', () => {
    expect(
      qrPath([
        [true, false],
        [false, true],
      ]),
    ).toBe('M0 0h1v1h-1zM1 1h1v1h-1z');
  });
});
