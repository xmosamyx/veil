'use strict';
// Runs before each web page. Makes common fingerprinting readings generic, and
// adds tiny per-site noise to canvas readings. Pages get no access to Veil.
const { contextBridge } = require('electron');

const arg = process.argv.find((a) => a.startsWith('--veil-seed='));
const seed = `${arg ? arg.slice(12) : Math.random()}|${location.hostname}`;
let h = 2166136261;
for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619) >>> 0;

contextBridge.executeInMainWorld({
  args: [h],
  func: (siteSeed) => {
    const getter = (proto, name, value) => {
      try { Object.defineProperty(proto, name, { get: () => value, configurable: true, enumerable: true }); } catch { /* absent */ }
    };
    getter(Navigator.prototype, 'hardwareConcurrency', 4);
    if ('deviceMemory' in Navigator.prototype) getter(Navigator.prototype, 'deviceMemory', 8);
    getter(Navigator.prototype, 'globalPrivacyControl', true);
    if (navigator.getBattery) Navigator.prototype.getBattery = () => Promise.reject(new DOMException('Not allowed', 'NotAllowedError'));

    const noise = (data) => {
      let s = siteSeed || 1;
      for (let i = 0; i < data.length; i += 4) {
        s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
        // Leave blank pixels alone so ordinary page graphics keep working.
        if (data[i + 3] !== 0 && (s & 31) === 0) data[i] ^= 1;
      }
    };
    const C2D = CanvasRenderingContext2D.prototype;
    const read = C2D.getImageData;
    C2D.getImageData = function getImageData(...a) {
      const img = read.apply(this, a);
      noise(img.data);
      return img;
    };
    const noisy = (canvas) => {
      if (!canvas.width || !canvas.height) return canvas;
      const c = document.createElement('canvas');
      c.width = canvas.width; c.height = canvas.height;
      const x = c.getContext('2d');
      x.drawImage(canvas, 0, 0);
      const img = read.call(x, 0, 0, c.width, c.height);
      noise(img.data);
      x.putImageData(img, 0, 0);
      return c;
    };
    const CP = HTMLCanvasElement.prototype;
    const toDataURL = CP.toDataURL;
    const toBlob = CP.toBlob;
    // drawImage throws nothing for tainted canvases but reading does, as it should.
    CP.toDataURL = function (...a) { return toDataURL.apply(noisy(this), a); };
    CP.toBlob = function (...a) { return toBlob.apply(noisy(this), a); };

    for (const G of [window.WebGLRenderingContext, window.WebGL2RenderingContext]) {
      if (!G) continue;
      const get = G.prototype.getParameter;
      G.prototype.getParameter = function getParameter(p) {
        if (p === 37445) return 'Google Inc. (Intel)';
        if (p === 37446) return 'ANGLE (Intel, Intel(R) UHD Graphics Direct3D11 vs_5_0 ps_5_0, D3D11)';
        return get.call(this, p);
      };
    }
  },
});
