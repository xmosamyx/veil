(function (check) {
  'use strict';
  const a = location.ancestorOrigins;
  const top = a && a.length ? a[a.length - 1] : location.href;
  for (const name of ['WebSocket', 'WebSocketStream', 'WebTransport']) {
    const Real = window[name];
    if (!Real) continue;
    window[name] = new Proxy(Real, {
      construct(target, args, self) {
        let url = '';
        try { url = new URL(args[0], document.baseURI).href.replace(/^http/, 'ws'); } catch { /* the engine reports bad addresses */ }
        // A blocked socket fails the way an unreachable one does.
        if (url && check(url, top)) args = [name === 'WebTransport' ? 'https://blocked.invalid/' : 'wss://blocked.invalid/'];
        return Reflect.construct(target, args, self === window[name] ? target : self);
      },
    });
    Real.prototype.constructor = window[name];
  }
})
