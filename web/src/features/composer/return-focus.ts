/** Focus the *same pane's* editor before a pick can open a confirmation dialog. Preserve the
 * selection. An outside click or a phone sheet must never cause an editor to take focus. */
export function resumeDraft(anchor: HTMLElement | null | undefined) {
  if (!anchor || anchor.closest('.app.mobile, [inert], [hidden]')) return;
  const editor = anchor.closest('.composer')?.querySelector<HTMLTextAreaElement>('.composer-box textarea:not(:disabled):not([readonly])');
  if (editor) editor.focus({ preventScroll: true });
  else (anchor.matches('button') ? anchor : anchor.querySelector('button'))?.focus({ preventScroll: true });
}
