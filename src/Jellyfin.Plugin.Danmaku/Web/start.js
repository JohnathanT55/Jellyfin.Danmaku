// Only this small factory is required at Web startup. The renderer loads independently.
(() => {
    'use strict';
    if (typeof window.JfDanmakuFactoryV1 !== 'undefined') return;
    const here = new URL(document.currentScript.src);
    const renderer = new URL('bridge.js', here);
    renderer.search = here.search;
    const mount = Symbol.for('jf.danmaku.web.mount.v1');
    const loaded = Symbol.for('jf.danmaku.web.requested.v1');
    window.JfDanmakuFactoryV1 = () => class {
        constructor(deps) {
            this.id = 'jf.danmaku.web.v1';
            this.name = 'Danmaku';
            this.type = 'danmaku-overlay';
            if (window[loaded] || renderer.origin !== location.origin) return;
            try {
                const script = document.createElement('script');
                script.src = renderer.href;
                script.async = true;
                script.onload = () => {
                    try { window[mount]?.(deps); }
                    catch { /* Keep the built-in player available. */ }
                    finally { script.onload = script.onerror = null; }
                };
                script.onerror = () => { script.onload = script.onerror = null; };
                window[loaded] = true;
                document.head.append(script);
            } catch { /* Optional renderer. */ }
        }
    };
})();
