import { describe, expect, it } from 'vitest';
import { displayModelId, splitChipLabel } from './presentation';

describe('model picker presentation', () => {
  it('labels known wire models without treating partner deployments or pinned builds as aliases', () => {
    expect(displayModelId('claude-sonnet-5-5')).toBe('Sonnet 5.5');
    expect(displayModelId('gemini-4-neon')).toBe('Gemini 4 Neon');
    expect(displayModelId('gemini-4-hydrogen')).toBe('Gemini 4 Hydrogen');
    expect(displayModelId('partner/gemini-4-neon')).toBe('partner/gemini-4-neon');
    expect(displayModelId('gpt-5.6-sol')).toBe('GPT-5.6 Sol');
    for (const id of ['partner/claude-sonnet-5-5', 'claude-haiku-4-5-20251001', 'sonnet', 'My custom name']) expect(displayModelId(id)).toBe(id);
  });
  it('keeps the source, phone effort level and supplied display names intact', () => {
    expect(splitChipLabel('A / B / claude-opus-5-5 · high', true)).toEqual({ source: 'A / B', title: 'Opus 5.5 · high' });
    expect(splitChipLabel('Local / Gemini Pro', true)).toEqual({ source: 'Local', title: 'Gemini Pro' });
    expect(splitChipLabel('A / B', false)).toEqual({ source: '', title: 'A / B' });
    expect(splitChipLabel('Pi Gemini 4 Neon', false)).toEqual({ source: '', title: 'Pi Gemini 4 Neon' });
  });
});
