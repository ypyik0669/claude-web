// A display hint for the timeline and run tab only. Never used by permissions, execution or copy.
// Peel one known wrapper only when it encloses the whole command. Keep compound operations visible.
export interface CommandPreview { kind: 'read' | 'cmd'; target: string }

const sh = /^(?:(?:\/[\w.-]+)*\/)?(?:ba|da|z|k)?sh\s+-(?:lc|cl|c)\s+(.+)$/s;
const pwsh = /^(?:pwsh|powershell)(?:\.exe)?\s+(?:-NoProfile\s+)?-(?:Command|c)\s+(.+)$/is;
const assignment = /^[A-Za-z_]\w*=(?:"[^"\n\x60\\]*"|'[^'\n]*'|[\w$./:@%+-]+)(?:[ \t]*;[ \t]*|[ \t]+|\r?\n)/;
const readFile = /^cat[ \t]+(?:--[ \t]+)?(?:"([^"$\x60\\\n]+)"|'([^'\n]+)'|([^\s"'\\\x60$;<>|&*?()[\]{}]+))$/;

export function commandPreview(raw: string): CommandPreview {
  let target = raw.trim();
  const wrapped = (sh.exec(target) ?? pwsh.exec(target))?.[1];
  if (wrapped) {
    // Typical Codex output is /bin/zsh -lc '…'. An inner closing quote followed by more
    // arguments is ambiguous. Do not drop any of them or label the whole script as a read.
    const quote = wrapped[0];
    if ((quote === "'" || quote === '"') && wrapped.length > 2 && wrapped.indexOf(quote, 1) === wrapped.length - 1) {
      target = wrapped.slice(1, -1).trim();
    }
  }

  // Keep executable substitutions and redirections visible. Large literal prefixes such as
  // TOOL_ROOT="$HOME/Library/Application Support/..." otherwise crowd the command off screen.
  let rest = target;
  for (let i = 0; i < 12; i++) {
    const m = assignment.exec(rest);
    if (!m || m[0].includes('$(')) break;
    rest = rest.slice(m[0].length).trimStart();
  }
  if (rest && rest !== target && !/^[;&|<>]/.test(rest)) target = '… ' + rest;

  const match = readFile.exec(target);
  const file = match?.[1] || match?.[2] || match?.[3];
  if (file && !file.startsWith('-')) {
    const leaf = file.split('/').pop();
    if (leaf) return { kind: 'read', target: leaf };
  }
  return { kind: 'cmd', target };
}
