import { expect, it } from 'vitest';
import { commandPreview } from './step-command';

it('brings the action and target to the front without mistaking a compound command for a read', () => {
  expect(commandPreview("/bin/zsh -lc 'cat backend/internal/agent.go'")).toEqual({ kind: 'read', target: 'agent.go' });
  expect(commandPreview("bash -c 'cat \"src/App Name.tsx\"'")).toEqual({ kind: 'read', target: 'App Name.tsx' });
  expect(commandPreview('/usr/bin/bash -lc "npm run test"').target).toBe('npm run test');
  expect(commandPreview('pwsh.exe -NoProfile -Command "Get-Item a.txt"').target).toBe('Get-Item a.txt');
  expect(commandPreview("/bin/zsh -lc 'TOOL_ROOT=\"$HOME/Library/Application Support/Studio\"; npm test'").target).toBe('… npm test');
  expect(commandPreview("zsh -lc 'cat main.ts | wc -l'")).toEqual({ kind: 'cmd', target: 'cat main.ts | wc -l' });
  for (const cmd of ['cat --help', 'cat a b', 'cat a > b', 'cat *.ts', 'cat $(pwd)', 'cat a && echo b', 'cat x\necho y', 'sh -c \'cat a\' && echo b', 'FOO="$(pwd)" npm test', 'FLAG=1']) {
    expect(commandPreview(cmd)).toEqual({ kind: 'cmd', target: cmd });
  }
});
