export type Os = 'win' | 'mac' | 'linux' | 'other';
export interface NavLike { userAgent: string; platform?: string; maxTouchPoints?: number; userAgentData?: { platform?: string } }

/**
 * Which installer to offer first. Phones, tablets (an iPad says "Mac" but has touch), ChromeOS and ARM Linux (the Linux
 * packages are x64) get the Windows and macOS buttons.
 */
export function detectOs(nav: NavLike): Os {
  if (/iPhone|iPad|iPod|Android|CrOS/i.test(nav.userAgent)) return 'other';
  const p = nav.userAgentData?.platform || nav.platform || nav.userAgent;
  if (/win/i.test(p)) return 'win';
  if (/mac/i.test(p)) return (nav.maxTouchPoints ?? 0) > 1 ? 'other' : 'mac';
  if (/linux/i.test(p)) return /aarch64|arm/i.test(`${nav.platform ?? ''} ${nav.userAgent}`) ? 'other' : 'linux';
  return 'other';
}
