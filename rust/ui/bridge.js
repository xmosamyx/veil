'use strict';
// Connects the window's buttons to the Rust side. Only Veil's own page gets `veilNative`.
{
  const native = window.veilNative;
  delete window.veilNative;
  const waiting = new Map();
  let next = 1;
  let onState = () => {};
  let onSignal = () => {};
  window.veil = Object.freeze({
    send: (cmd, arg) => new Promise((ok, no) => {
      const id = next++;
      waiting.set(id, [ok, no]);
      native(id, String(cmd), JSON.stringify(arg ?? null));
    }),
    onState: (fn) => { onState = fn; },
    onSignal: (fn) => { onSignal = fn; },
  });
  // Called by the Rust side only.
  window.veilReceive = (kind, a, b) => {
    if (kind === 'state') onState(a);
    else if (kind === 'signal') onSignal(a, b);
    else { const w = waiting.get(a); waiting.delete(a); w?.[kind === 'ok' ? 0 : 1](b); }
  };
}
