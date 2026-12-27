/** Somebody who just starts typing writes into the field, wherever the cursor was. `open` says whether it takes anything right now. */
export function typeInto(field, open) {
  document.addEventListener('keydown', event => {
    const { key, target } = event, special = event.getModifierState('AltGraph') || (event.altKey && !/^[ -~]$/.test(key));
    if (key !== 'Dead' && (key.length !== 1 || key === ' ')) return;
    if (event.isComposing || event.metaKey || ((event.ctrlKey || event.altKey) && !special)) return;
    if (!open() || target.closest?.('input, textarea, select')) return;
    field.focus({ preventScroll: true });                    // the letter itself then lands in the field
    field.setSelectionRange(field.value.length, field.value.length);
  });
}
