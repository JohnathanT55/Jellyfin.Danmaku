'use strict';
// Real Chrome, ephemeral context. No trace, screenshots, request bodies or login details on disk.
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const loadPlayer = () => {
    try { return require('playwright-core'); }
    catch { return require(path.join(root, '.local/browser/node_modules/playwright-core')); }
};
function check(ok, message) {
    if (!ok) throw Object.assign(new Error(message), { safe: true });
}
function config() {
    const data = {};
    const env = path.join(root, '.env');
    if (fs.existsSync(env)) {
        for (const line of fs.readFileSync(env,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/)) {
            const sep = line.indexOf('=');
            if (sep < 1 || line.trimStart().startsWith('#')) continue;
            const v = line.slice(sep + 1);
            data[line.slice(0,sep).trim().toLowerCase()] = /^(["']).*\1$/.test(v) ? v.slice(1,-1) : v;
        }
    }
    for (const [key,v] of Object.entries(process.env)) {
        if (key.startsWith('JELLYFIN_') && v) data[key.toLowerCase()] = v;
    }
    return data;
}
function baseUrl(value, publicOnly = false) {
    check(value, 'Missing Jellyfin URL');
    const u = new URL(value);
    const lan = /^(?:localhost|\[::1\]|[\w.-]+\.(?:lan|local)|(?:127|10)\.\d+\.\d+\.\d+|(?:192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d+\.\d+)$/.test(u.hostname);
    check(!u.username && !u.password && !u.search && !u.hash &&
        (u.protocol === 'https:' || (!publicOnly && u.protocol === 'http:' && lan)), 'Use a trusted Jellyfin URL');
    return u.href.replace(/\/+$/,'');
}
const arg = key => process.argv.slice(2).includes(key);
let phase = 'setup';
async function main() {
    const {chromium} = loadPlayer();
    const cfg = config();
    const local = baseUrl(cfg.jellyfin_url);
    const base = arg('--public') ? baseUrl(cfg.jellyfin_public_url, true) : local;
    const url = new URL(base);
    const item = (cfg.jellyfin_test_item || '').replaceAll('-','').toLowerCase();
    check(/^[a-f\d]{32}$/.test(item), 'Set JELLYFIN_TEST_ITEM to an accessible video with early comments');
    const user = cfg.jellyfin_username || cfg.account;
    const password = cfg.jellyfin_password || cfg.password;
    check(user && password, 'Missing credentials');
    const browser = await chromium.launch({channel:'chrome', headless:true,
        args:['--mute-audio','--disable-sync','--disable-background-networking']});
    const context = await browser.newContext({viewport:{width:1440,height:900}, locale:'zh-CN', serviceWorkers:'block'});
    const page = await context.newPage();
    page.setDefaultTimeout(arg('--public') ? 45000 : 18000);
    let auth, loggedIn = false, successful = false, bridgeHits = 0, crossOrigin = 0, searches = 0;
    const routes = [];
    let adminRequests = 0;
    const fallback = arg('--without-bridge');
    const manualSearch = arg('--manual-logvar');
    check(!arg('--reuse-preview') || manualSearch, 'Use --reuse-preview with --manual-logvar');
    const delayed = arg('--late-bridge');
    let releaseRenderer;
    const canLoad = new Promise(resolve => { releaseRenderer = resolve; });
    let failedPlugin = false;
    page.on('console', m => {
        if (/failed loading plugins/i.test(m.text()) && m.text().includes('JfDanmakuFactoryV1')) failedPlugin = true;
    });
    check(!(delayed && fallback), 'Select either delayed or missing renderer');
    check(!(manualSearch && fallback), 'Select either manual search or script fallback');
    try {
        phase = 'verify origin';
        async function serverId(host) {
            const info = await context.request.get(host + '/System/Info/Public', {maxRedirects:0,timeout:18000});
            check(info.ok(), 'Failed to read Jellyfin identity');
            const value = (await info.json()).Id;
            check(!!value, 'No Jellyfin server ID');
            return value.toLowerCase();
        }
        const id = await serverId(local);
        if (cfg.jellyfin_server_id) check(id === cfg.jellyfin_server_id.toLowerCase(), 'Server ID mismatch');
        if (base !== local) check(await serverId(base) === id, 'Public origin points to a different server');
        // Do not send the test login or playback to unrelated services.
        await context.route('**/*', async route => {
            const req = route.request();
            const u = new URL(req.url());
            if (u.protocol === 'https:' || u.protocol === 'http:') {
                if (u.origin !== url.origin) {
                    if (/\/Danmaku\/|\/api\/v2\//i.test(u.pathname)) crossOrigin++;
                    return route.abort();
                }
                if (/\/Danmaku\/Admin(?:\/|$)/i.test(u.pathname)) {
                    adminRequests++;
                    if (arg('--reuse-preview') && req.method()==='PUT') return route.abort();
                }
                if (/\/Danmaku\/Items\/[^/]+\/Search$/i.test(u.pathname)) searches++;
                if (/\/Sessions\/Playing(?:\/|$)/i.test(u.pathname) && req.method() === 'POST')
                    return route.fulfill({status:204});
                if (/\/Danmaku\/bridge\.js$/i.test(u.pathname)) {
                    bridgeHits++;
                    if (delayed) await canLoad;
                    if (fallback) return route.fulfill({status:404,body:'',contentType:'application/javascript'});
                }
            }
            return route.continue();
        });
        page.on('response', r => {
            const u = new URL(r.url());
            if (/\/Danmaku\/Items\/[^/]+\/Comments$/i.test(u.pathname)) {
                const valid = u.origin === url.origin && u.pathname.toLowerCase().includes('/' + item + '/') &&
                    r.status() === 200 && /no-store/i.test(r.headers()['cache-control'] || '') &&
                    !/^(HIT|STALE|REVALIDATED)$/i.test(r.headers()['cf-cache-status'] || '');
                routes.push(valid);
            }
            if (/\/Users\/AuthenticateByName$/i.test(u.pathname) && u.origin === url.origin && r.status() === 200)
                auth = r.json().then(data => data.AccessToken).catch(() => '');
        });
        phase = 'Jellyfin login';
        const first = await page.goto(base + '/web/index.html',{waitUntil:'domcontentloaded',timeout:30000});
        check(first.status() === 200 && new URL(page.url()).origin === url.origin, 'Unexpected login page');
        const manual = page.locator('.btnManual:visible, .btnManualLogin:visible, #btnManual:visible, button:visible').filter({hasText:/手动|手動|Manual/}).first();
        const name = page.locator('input[autocomplete="username"]:visible,#txtManualName:visible,#txtUsername:visible,input[type="text"]:visible').first();
        const pw = page.locator('input[type="password"]:visible').first();
        phase = 'login form';
        // Wait for the login route to settle before selecting the visible account controls.
        await page.waitForFunction(() =>
            [...document.querySelectorAll('input[type=password],.btnManualLogin,.btnManual,#btnManual,button')]
                .some(el => el.getClientRects().length && (el.matches('input[type=password]') ||
                    /手动|手動|Manual/.test(el.textContent))), null,{timeout:arg('--public')?60000:30000,polling:200});
        if (!await name.isVisible() && await manual.isVisible()) await manual.click();
        phase = 'username input';
        await name.waitFor({state:'visible'});
        await pw.waitFor({state:'visible'});
        check(new URL(page.url()).origin === url.origin, 'Unexpected login origin');
        await name.fill(user);
        await pw.fill(password);
        phase = 'authentication response';
        const [login] = await Promise.all([
            page.waitForResponse(r => /\/Users\/AuthenticateByName$/i.test(new URL(r.url()).pathname), {timeout:25000}),
            pw.press('Enter')
        ]);
        check(login.status()===200, 'Jellyfin login rejected');
        const admin = (await login.json()).User.Policy.IsAdministrator;
        check(typeof admin==='boolean','Could not determine user role');
        phase = 'current user';
        await page.waitForFunction(() => !!window.ApiClient?.getCurrentUserId());
        loggedIn = true;
        phase = 'post-login route';
        await page.waitForFunction(() => !location.hash.includes('/login') && !document.querySelector('input[type=password]:focus'));
        if (!delayed && !fallback) {
            await page.waitForFunction(() => !!window[Symbol.for('jf.danmaku.web.active.v1')]);
        }
        check(await page.evaluate(() => typeof window.JfDanmakuFactoryV1 === 'function'), 'Factory missing');
        check(!failedPlugin, 'Plugin registration failed');
        if (arg('--first-run')) {
            phase = 'first configuration';
            check(admin, 'Admin required for --first-run');
            await require('./first_run.cjs')({page,base,check});
            console.log('PASS first configuration (sample data, writes intercepted)');
            return;
        }
        if (arg('--season-panel')) {
            check(admin, 'Admin required for --season-panel');
            phase = 'admin season preview';
            await page.goto(base + '/web/index.html#/configurationpage?name=JfDanmaku&itemId=' + item);
            const control = name => page.locator('#jfDanmakuConfig [data-el="'+name+'"]:visible').first();
            await control('setSeason').waitFor();
            const [preview] = await Promise.all([
                page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/AutoMatch'), {timeout:26000}),
                control('autoPreview').click()
            ]);
            check(preview.ok(), 'Preview failed');
            const data = await preview.json();
            check(data.episodeId && data.provider && data.same, 'Expected matching bound episode');
            await page.waitForFunction(id => document.querySelector('#jfDanmakuConfig [data-el=autoResult]')
                ?.textContent.includes(id), String(data.episodeId));
            phase = 'select season candidate and cancel';
            const [search] = await Promise.all([
                page.waitForResponse(r => new URL(r.url()).pathname.endsWith('/Admin/Search'), {timeout:26000}),
                control('search').click()
            ]);
            check(search.ok(), 'Candidate lookup failed');
            const choices = await search.json();
            const index = choices.findIndex(c => c.source.episodeId === data.episodeId && c.index > 0);
            check(index >= 0, 'Previewed episode missing from search');
            await control('choices').selectOption({value:String(index)});
            const before = await control('seasonInfo').innerText();
            let writes = 0;
            const guard = async route => {
                if (route.request().method() === 'GET') return route.continue();
                writes++;
                return route.abort();
            };
            await page.route('**/Danmaku/Admin/**',guard);
            let confirmed = false;
            page.once('dialog',async dialog => {
                confirmed = dialog.type() === 'confirm' && dialog.message().includes(choices[index].episode);
                await dialog.dismiss();
            });
            await control('setSeason').click();
            check(confirmed && !writes && await control('seasonInfo').innerText() === before, 'Cancel modified a season');
            await page.unroute('**/Danmaku/Admin/**',guard);
            for (const [width, height] of [[390,844],[844,390],[1366,768]]) {
                await page.setViewportSize({width,height});
                const fits = await control('seasonPanel').evaluate(panel => {
                    const r = panel.getBoundingClientRect();
                    return panel.scrollWidth <= panel.clientWidth+1 && r.left >= 0 && r.right <= innerWidth+1;
                });
                check(fits, 'Season panel overflow');
            }
            await page.setViewportSize({width:1440,height:900});
            console.log('season panel preview, candidate selection, cancel and layout OK');
            phase = 'server display defaults without saving';
            const settings=page.locator('#jfDanmakuConfig:visible').first();
            check(await settings.locator('[data-el=allUsers],[data-el=users],[data-el=allowDirectBili]').count()===0,
                'Obsolete account settings still visible');
            const defaults=settings.locator('details').filter({has:page.locator('[data-el=defaults]')});
            await defaults.locator('summary').click();
            const keys=await defaults.locator('[data-pref]').evaluateAll(fields=>fields.map(f=>f.dataset.pref));
            for (const key of ['enabled','area','opacity','fontSize','travelSeconds','fixedSeconds','perSecond',
                'typeface','weight','outline','script','italic','monochrome','showTop','showBottom','showScroll',
                'showReverse','avoidOverlap','deduplicate','blocked']) {
                check(keys.filter(k=>k===key).length===1,'Missing or duplicate default '+key);
            }
            check(await defaults.locator('[data-origin]').count()===4,'Missing origin filters');
            for (const [width,height] of [[390,844],[844,390],[1366,768]]) {
                await page.setViewportSize({width,height});
                check(await defaults.evaluate(box=>box.scrollWidth<=box.clientWidth+1 &&
                    box.getBoundingClientRect().right<=innerWidth+1),'Display defaults overflow');
            }
            await page.setViewportSize({width:1440,height:900});
            await defaults.locator('summary').click();
            phase = 'check settings payload without writing to server';
            const selected = await control('libraries').locator('input:checked').evaluateAll(inputs=>inputs.map(i=>i.value));
            const blockSave = async route => {
                if (route.request().method()==='GET') return route.continue();
                return route.fulfill({status:409, contentType:'application/json', body:'{"error":"stale"}'});
            };
            await page.route('**/Danmaku/Admin',blockSave);
            try {
                const [blocked] = await Promise.all([
                    page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/Danmaku/Admin') && r.request().method()==='PUT'),
                    control('save').click()
                ]);
                const payload=blocked.request().postDataJSON();
                check(blocked.status()===409 && selected.length>0 &&
                    JSON.stringify(payload.options.libraries)===JSON.stringify(selected),'Library selection not preserved');
                check(!['allUsers','users','allowDirectBili'].some(k=>k in payload.options),'Obsolete fields sent with settings');
                check(payload.providers.every(p=>!p.token && !p.clearToken),'Credential change on unchanged form');
            } finally { await page.unroute('**/Danmaku/Admin',blockSave); }
            console.log('admin display defaults, filters, layout and settings payload OK');
        }
        phase = 'start playback';
        await page.goto(base + '/web/index.html#/details?id=' + item,{waitUntil:'domcontentloaded'});
        await page.locator('button.btnPlay:visible,.mainDetailButtons .btnPlay:visible,button[title="播放"]:visible,button[aria-label="播放"]:visible').first().click();
        const video = page.locator('video.htmlvideoplayer').first();
        await video.waitFor({state:'attached'});
        await video.evaluate(v => v.play().catch(() => {}));
        await page.waitForFunction(() => {
            const v = document.querySelector('video.htmlvideoplayer');
            return v && !v.paused && v.currentTime > .3 && v.readyState >= 2;
        },null,{timeout:35000});
        console.log('video',await video.evaluate(v => v.currentSrc.startsWith('blob:') ? 'MSE' : 'stream'));
        if (delayed) {
            check(!routes.length && !await page.locator('.jfdk-layer').count(), 'Renderer started before release');
            releaseRenderer();
            console.log('released renderer after playback started');
        }
        check(!failedPlugin && bridgeHits === 1, 'Renderer request count or registration mismatch');
        if (fallback) {
            await page.waitForFunction(() => document.querySelector('video.htmlvideoplayer')?.currentTime > 2);
            check(!routes.length && !await page.locator('.jfdk-layer,.jfdk-btn').count(), 'Bridge unexpectedly active');
            console.log('bridge missing, playback continues');
        } else {
            phase = 'visible comments';
            const layer = page.locator('.jfdk-layer');
            const panel = page.locator('.jfdk-panel');
            const button = page.locator('.jfdk-btn');
            await page.waitForFunction(() => !!document.querySelector('.jfdk-layer>span'),null,{timeout:42000});
            check(await layer.count() === 1 && await button.count() === 1 && await panel.count() === 1, 'Duplicate player UI');
            check(routes.length > 0 && routes.every(Boolean), 'Invalid, cached or wrong episode response');
            console.log('same-origin comments, single overlay, no shared cache');
            if (arg('--motion')) {
                phase = 'measure steady scrolling';
                const stats = await layer.evaluate(async l => {
                    const v=document.querySelector('video.htmlvideoplayer');
                    const samples=[], gaps=[], jitter=[];
                    let last, seen=new Map(), prev, dropped=0, count=0;
                    const begin=performance.now();
                    const read=()=>new Promise(resolve=>requestAnimationFrame(resolve));
                    while (performance.now()-begin < 9000) {
                        const t=await read(), media=v.currentTime;
                        const current=new Map(), moving=[];
                        for (const n of [...l.children].slice(0,12)) {
                            const x=n.getBoundingClientRect().x;
                            current.set(n,x);
                            if (seen.has(n)) moving.push(Math.abs(seen.get(n)-x));
                        }
                        if (last && !v.paused && v.readyState>=3 && !v.seeking && moving.length>=2) {
                            const gap=t-last;
                            gaps.push(gap);
                            const dx=Math.max(...moving);
                            if (dx<.01) dropped++;
                            samples.push(dx);
                            count+=current.size;
                            if (media > prev && gap>0) jitter.push(Math.abs((media-prev)*1000-gap));
                        }
                        seen=current;
                        last=t;
                        prev=media;
                    }
                    const p=(a,q)=>+(a.sort((x,y)=>x-y)[Math.floor(q*a.length)] || 0).toFixed(2);
                    return {samples:samples.length,avgNodes:+(count/samples.length).toFixed(1),
                        stationary:dropped,p50px:p(samples,.5),p95px:p(samples,.95),p99px:p(samples,.99),
                        p50ms:p(gaps,.5),p95ms:p(gaps,.95),p99ms:p(gaps,.99),mediaJitter95:p(jitter,.95)};
                });
                console.log('motion',JSON.stringify(stats));
                check(stats.samples>80,'Not enough scrolling frames');
                check(stats.stationary/stats.samples<0.1,'Repeated position samples while playing');
            }
            if (arg('--display-settings')) {
                const tab=name=>panel.locator('[data-tab='+name+']').click();
                const field=name=>panel.locator('[data-f='+name+']');
                const ctrl=name=>panel.locator('[data-a='+name+']');
                await page.mouse.move(40,40);
                await page.mouse.move(850,700,{steps:10});
                await button.click();
                phase = 'appearance and Chinese conversion';
                await tab('style');
                await field('typeface').fill('Microsoft YaHei');
                await field('italic').check();
                await field('monochrome').check();
                await field('outline').selectOption('2');
                for (const [code,needle] of [['simplified','欢迎观看'],['traditional','彈幕預覽']]) {
                    await field('script').selectOption(code);
                    await page.waitForFunction(text=>document.querySelector('[data-a=sample]')?.textContent.includes(text),needle);
                }
                const result=await layer.evaluate(l=>[l.style.fontStyle,l.style.fontFamily,l.style.textShadow]);
                check(result[0]==='italic' && result[1].includes('YaHei') && result[2], 'Font or outline not applied');
                phase='mode filters';
                await tab('display');
                for (const key of ['showTop','showBottom','showReverse','showScroll']) await field(key).uncheck();
                check(await layer.locator('span').count()===0,'Mode filter not applied');
                await field('showScroll').check();
                await layer.locator('span').first().waitFor({state:'attached'});
                await ctrl('debug').locator('summary').click();
                await page.waitForFunction(()=>document.querySelector('[data-a=stats]')?.textContent.includes('帧/秒'));
                phase='origin filters and preview undo';
                await tab('filter');
                const boxes=panel.locator('[data-origin]');
                for (const box of await boxes.all()) await box.check();
                check(await layer.locator('span').count()===0,'Origin filter not applied');
                await field('blocked').fill('示例词\n第二个词');
                await ctrl('undo').click();
                await layer.locator('span').first().waitFor({state:'attached'});
                check(!await ctrl('undo').isVisible(),'Undo did not restore preferences');
                await tab('source');
                await ctrl('shift').fill('1.3');
                await ctrl('shift').press('Enter');
                check((await ctrl('offset').innerText()).includes('1.3'),'Decimal shift rejected');
                await ctrl('zero').click();
                check((await ctrl('offset').innerText()).includes('0.0'),'Reset shift failed');
                await ctrl('close').click();
                phase='seek and resume';
                await video.evaluate(v=>{v.currentTime=16;});
                await page.waitForFunction(()=>{
                    const v=document.querySelector('video.htmlvideoplayer');
                    return v && !v.paused && v.currentTime>16.2 && !v.seeking && !!document.querySelector('.jfdk-layer>span');
                });
                console.log('font, scripts, modes, origin filters, diagnostics, undo, shift, seek OK');
            }
            if (manualSearch) {
                phase = 'manual LogVar switch';
                const control = name => panel.locator('[data-a='+name+']');
                await page.mouse.move(30,35);
                await page.mouse.move(860,760,{steps:14});
                await button.click();
                const providerName = cfg.jellyfin_logvar_name || 'LogVar';
                const needle = cfg.jellyfin_test_choice;
                check(needle, 'Set JELLYFIN_TEST_CHOICE to a unique result for the active video');
                const labels = await control('providers').locator('option').allInnerTexts();
                check(labels.includes(providerName), 'Manual backup provider is unavailable');
                await control('providers').selectOption({label:providerName});
                await page.waitForTimeout(350);
                check(searches === 0, 'Selecting a provider triggered an unexpected search');
                phase='automatic current episode lookup';
                const searchReply = () => page.waitForResponse(r => /\/Search$/.test(new URL(r.url()).pathname) &&
                    r.request().method()==='POST', {timeout:38000});
                const waitTicket = () => page.waitForResponse(r => /\/Comments\?ticket=/.test(r.url()), {timeout:48000});
                const [lookup, auto] = await Promise.all([searchReply(),waitTicket(),control('auto').click()]);
                check(lookup.ok() && auto.ok() && searches===1, 'Automatic provider selection failed');
                const results=await lookup.json();
                const best=results.items.filter(c=>c.recommended);
                check(best.length===1 && best[0].episode.includes(needle),'Incorrect automatic episode');
                check(results.items.every(c=>!c.source && !c.reference && !c.episodeId),'Internal metadata exposed');
                const alt=await auto.json();
                check(alt.status==='temporary' && alt.provider===providerName && alt.lines.length>0,'Auto selection empty');
                await control('sources').locator('option[data-temporary]').waitFor({state:'attached'});
                phase='keep active comments when toggling display';
                const enabled=panel.locator('[data-f=enabled]');
                await enabled.uncheck();
                check(await layer.locator('span').count()===0,'Hiding comments failed');
                await enabled.check();
                await layer.locator('span').first().waitFor({state:'attached'});
                check(routes.length===2 && searches===1,'Toggling display fetched temporary comments again');
                phase='manual keyword search';
                await control('manual').click();
                const keyword=cfg.jellyfin_test_keyword;
                check(keyword,'Set JELLYFIN_TEST_KEYWORD to a known alternate title');
                await control('keyword').fill(keyword);
                await page.waitForTimeout(3100);
                const [manual] = await Promise.all([searchReply(),control('keyword').press('Enter')]);
                check(manual.ok() && searches===2, 'Manual search failed');
                const list=(await manual.json()).items;
                const matches=list.filter(c=>c.episode.includes(needle));
                check(matches.length===1,'Selected anime must contain one matching candidate');
                check(manual.request().postDataJSON().keyword===keyword,'Typed search was ignored');
                await control('groups').selectOption({value:String(matches[0].row)});
                await control('choices').selectOption({value:matches[0].ticket});
                check(routes.length===2,'Manual browsing changed the current source');
                const [temporary] = await Promise.all([waitTicket(),control('apply').click()]);
                const chosen=await temporary.json();
                check(chosen.status==='temporary' && chosen.provider===providerName && chosen.lines.length>0,'Manual comments missing');
                await page.waitForFunction(t=>document.querySelector('[data-a=sources]')?.value==='ticket='+t,matches[0].ticket);
                if (arg('--reuse-preview')) {
                    phase='player season confirmation';
                    check(admin && matches[0].canReuse, 'Expected an eligible admin season choice');
                    const reuse=control('reuse');
                    await reuse.waitFor({state:'visible'});
                    let intercepted=0;
                    const proxy=async route=>{
                        intercepted++;
                        const body=route.request().postDataJSON();
                        check(route.request().method()==='PUT' && Object.keys(body).length===1 &&
                            body.ticket===matches[0].ticket,'Unexpected season payload');
                        const target=new URL(route.request().url());
                        check(target.origin===url.origin && target.pathname.endsWith('/SeasonChoice'), 'Wrong preview endpoint');
                        target.searchParams.set('preview','true');
                        const reply=await route.fetch({url:target.href, maxRedirects:0, timeout:45000});
                        const verified=await reply.json();
                        check(reply.ok() && verified.verified && !verified.saved && verified.libraryCount===0,
                            'Live server rejected the LogVar season preview');
                        await route.fulfill({json:{saved:true}});
                    };
                    const pattern='**/Danmaku/Admin/Items/*/SeasonChoice';
                    await page.route(pattern,proxy);
                    try {
                        page.once('dialog', d=>d.dismiss());
                        await reuse.click();
                        check(intercepted===0 && await reuse.isVisible(), 'Cancel changed the season');
                        page.once('dialog', d=>d.accept());
                        await reuse.click();
                        await control('searchNote').filter({hasText:'已记住本季来源'}).waitFor({timeout:50000});
                        check(intercepted===1,'Expected only one intercepted save');
                    } finally {await page.unroute(pattern,proxy);}
                    console.log('player season rule, confirmation and cancellation OK (server preview only)');
                }
                await control('providers').selectOption({index:labels.findIndex(label=>label!==providerName)});
                check(!await control('choices').locator('option').count(),'Stale providers still visible');
                const [reset] = await Promise.all([
                    page.waitForResponse(r => /\/Comments\?index=0/.test(r.url()), {timeout:46000}),
                    control('sources').selectOption({index:0})
                ]);
                const original = await reset.json();
                check(original.provider !== providerName && original.lines.length > 0,'Could not restore default source');
                await control('close').click();
                console.log('provider auto',alt.lines.length,'manual groups',new Set(list.map(c=>c.row)).size,
                    'manual',chosen.lines.length,'primary',original.lines.length);
            }
            if (arg('--direct-bv')) {
                phase = 'public BV for this play only';
                const bv=cfg.jellyfin_test_bv;
                check(/^BV[A-Za-z0-9]{10}(?:\?p=[1-9]\d{0,3})?$/.test(bv || ''),'Set JELLYFIN_TEST_BV to a public BV for this video');
                const control=name=>panel.locator('[data-a='+name+']');
                await page.mouse.move(30,35);
                await page.mouse.move(860,760,{steps:14});
                await button.click();
                await control('biliBox').locator('summary').click();
                await control('biliInput').fill('https://www.bilibili.com/video/'+bv);
                const [reply, loaded]=await Promise.all([
                    page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/Bilibili')),
                    page.waitForResponse(r=>/\/Comments\?ticket=/.test(r.url()),{timeout:48000}),
                    control('direct').click()
                ]);
                check(reply.ok() && loaded.ok() && reply.request().postDataJSON().direct,'Direct BV failed');
                const current=await loaded.json();
                check(current.status==='temporary' && current.provider==='B 站直读' && current.lines.length>0 &&
                    current.lines.every(c=>c.origin===1),'Direct source returned unexpected data');
                await control('sources').locator('option[data-temporary]').waitFor({state:'attached'});
                await control('biliInput').fill('invalid');
                const [bad]=await Promise.all([
                    page.waitForResponse(r=>new URL(r.url()).pathname.endsWith('/Bilibili')),
                    control('direct').click()
                ]);
                check(bad.status()===400 && (await control('sources').inputValue()).startsWith('ticket='),
                    'Invalid BV replaced the current source');
                const [reset] = await Promise.all([
                    page.waitForResponse(r=>/\/Comments\?index=0/.test(r.url()),{timeout:46000}),
                    control('sources').selectOption({index:0})
                ]);
                const original=await reset.json();
                check(original.provider!==current.provider && original.lines.length>0,'Original source not restored');
                console.log('BV OK',current.lines.length,'invalid input retained prior selection, original restored',original.lines.length);
                await control('close').click();
            }
            phase = 'pause and resume';
            await video.evaluate(v => v.pause());
            const positions = () => layer.evaluate(l => [...l.children].map(n => n.style.transform).join('|'));
            const frozen = await positions();
            await page.waitForTimeout(350);
            check(frozen === await positions(), 'Comments moved on pause');
            await video.evaluate(v => { v.playbackRate = 1.5; return v.play(); });
            for (const [width,height] of [[390,844],[844,390],[1366,768]]) {
                phase = 'controls at ' + width;
                await page.setViewportSize({width,height});
                await page.mouse.move(30,35);
                await page.mouse.move(width*.46,height*.67,{steps:15});
                await button.click();
                await panel.waitFor({state:'visible'});
                await panel.locator('[data-tab=source]').click();
                const fits = await panel.evaluate(p => {
                    const r = p.getBoundingClientRect();
                    return p.scrollWidth <= p.clientWidth+1 && r.left >= 0 && r.right <= innerWidth+1 &&
                        r.top >= 0 && r.bottom <= innerHeight+1;
                });
                check(fits,'Panel overflow');
                for (const tab of ['source','style','display','filter']) {
                    await panel.locator('[data-tab='+tab+']').click();
                    const ok=await panel.evaluate(p=> {
                        const body=p.querySelector('.dk-body');
                        return body.clientHeight>=90 && body.scrollWidth<=body.clientWidth+1;
                    });
                    check(ok,'Content overflow or unusable panel at '+width+' '+tab);
                }
                await panel.locator('[data-tab=source]').click();
                if (width === 1366) {
                    await panel.locator('[data-a=later]').click();
                    check((await panel.locator('[data-a=offset]').innerText()).includes('0.5'),'Offset not updated');
                    await panel.locator('[data-a=earlier]').click();
                    const manage = panel.locator('[data-a=admin] a');
                    check(await manage.isVisible()===admin,'Administration link does not match role');
                    if (admin) {
                        const link = new URL(await manage.getAttribute('href'));
                        check(link.origin === url.origin && link.hash.includes('itemId=' + item), 'Admin link mismatch');
                    }
                }
                await panel.locator('[data-a=close]').click();
                console.log('controls',width,height,'OK');
            }
        }
        check(admin || adminRequests===0,'Player required an admin request');
        check(manualSearch || searches===0, 'Unexpected manual provider search');
        check(crossOrigin === 0,'Browser contacted an external provider');
        phase = 'player teardown';
        await page.keyboard.press('Escape');
        await page.waitForTimeout(450);
        if (await video.count()) await page.goBack({waitUntil:'domcontentloaded'});
        await page.waitForFunction(() => !document.querySelector('.jfdk-layer,.jfdk-panel,.jfdk-btn'));
        check(routes.every(Boolean), 'Invalid response while playing');
        successful = true;
    } finally {
        releaseRenderer();
        let ended = !loggedIn && !auth;
        if (loggedIn) {
            ended = await page.evaluate(async () => {
                const api = window.ApiClient;
                const headers = {};
                api.setRequestHeaders(headers);
                const url = new URL(api.getUrl('Sessions/Logout'), location.href);
                if (url.origin !== location.origin) return false;
                return (await fetch(url, {method:'POST',headers,redirect:'error'})).ok;
            }).catch(() => false);
        }
        if (!ended && auth) {
            const token = await auth;
            if (token) {
                ended = await context.request.post(base+'/Sessions/Logout', {
                    headers:{Authorization:'MediaBrowser Client="Danmaku acceptance", Device="Browser", DeviceId="DanmakuLocalQa", Version="0.1", Token="'+token+'"'},
                    maxRedirects:0
                }).then(r => r.ok()).catch(() => false);
            }
        }
        await context.close().catch(() => {});
        await browser.close();
        check(ended,'Could not confirm logout');
    }
    if (successful) console.log('PASS (logged out)');
}
main().catch(e => {
    console.error('FAIL',phase,e.safe ? e.message : e.name);
    process.exitCode=1;
});
