import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { extractTarGzFile } from './archive.js';

describe('extractTarGzFile', () => {
  it('rejects, instead of crashing the process, when the archive cannot be read', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'archive-'));
    try {
      await expect(extractTarGzFile(path.join(dir, 'missing.tgz'), path.join(dir, 'out'))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
