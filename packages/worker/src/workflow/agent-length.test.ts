import { describe, expect, it } from 'vitest';
import { overLength } from './agent';

describe('a proposed text longer than its tool allows', () => {
  const schema = { type: 'object', properties: { notes: { type: 'string', maxLength: 10 }, fundId: { type: 'string' } } };

  it('is refused with its size, so the agent can shorten it', () => {
    expect(overLength({ notes: 'a'.repeat(11) }, schema)).toBe('notes is 11 bytes; the most it can hold is 10. Shorten it and propose again.');
  });

  it('counts bytes, as the store does, not characters', () => {
    expect(overLength({ notes: '−−−−' }, schema)).toMatch(/^notes is 12 bytes/);
  });

  it('passes text that fits, and a field with no limit', () => {
    expect(overLength({ notes: 'short', fundId: 'x'.repeat(500) }, schema)).toBeNull();
    expect(overLength({ notes: 'a'.repeat(50) }, undefined)).toBeNull();
  });
});
