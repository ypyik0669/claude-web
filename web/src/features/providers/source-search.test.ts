import { expect, it } from 'vitest';
import { matchesPi, matchesSource } from './source-search';

it('matches source and description words without confusing Pi with API or Copilot', () => {
  for (const name of ['Gemini API', 'GitHub Copilot', 'Pixel', 'CLIProxyAPI']) expect(matchesSource('Pi', name)).toBe(false);
  expect(matchesSource('pi', 'Pi · Gemini')).toBe(true);
  expect(matchesSource('gemini  api', 'Google Gemini', 'API Key')).toBe(true);
  expect(matchesSource(' ', 'demo')).toBe(true);
});

it('can find the subscription by client, model or plan, never as an API key or web login', () => {
  for (const q of ['Pi', 'Gemini', 'Pi Gemini', 'google-ai-ultra', ' Google AI Ultra ', 'Pi sign in', 'google login']) {
    expect(matchesPi(q)).toBe(true);
  }
  for (const q of ['api', 'gemini web', 'gemini key', 'gemini api', 'copilot']) expect(matchesPi(q)).toBe(false);
});
