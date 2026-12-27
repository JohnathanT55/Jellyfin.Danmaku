'use strict';

// Only exercise the configuration UI. Never forward a sample provider or save to the server.
module.exports = async function firstRun({page, base, check}) {
    const sample = {
        revision:0, bindingRevision:0, providers:[], version:'0.4.0.0', states:{}, count:0, web:'disabled',
        libraries:[{id:'11111111111111111111111111111111',name:'动画剧集'},
                   {id:'22222222222222222222222222222222',name:'动画电影'}],
        options:{libraries:[],primary:'00000000-0000-0000-0000-000000000000',defaults:{showFixed:true,blockOrigins:0}}
    };
    let submitted, writes = 0;
    await page.route(/\/Danmaku\/Admin\b/i, async route => {
        const req = route.request(), url = new URL(req.url());
        if (url.origin !== new URL(base).origin || !url.pathname.endsWith('/Danmaku/Admin')) return route.abort();
        if (req.method() === 'GET') return route.fulfill({json:sample});
        if (req.method() !== 'PUT') return route.abort();
        writes++;
        submitted = req.postDataJSON();
        return route.fulfill({json:{...sample,...submitted,revision:2}});
    });
    await page.goto(base + '/web/index.html#/configurationpage?name=JfDanmaku');
    const view = page.locator('#jfDanmakuConfig:visible');
    const el = name => view.locator('[data-el="'+name+'"]');
    await el('welcome').waitFor({state:'visible'});
    check(await el('autoSearch').isChecked() && await el('allowUserSearch').isChecked(), 'Missing first-use defaults');
    for (const k of ['enabled','webEnabled']) await el(k).check();
    await el('save').click();
    await el('feedback').filter({hasText:'至少选一个媒体库'}).waitFor();
    await el('libraries').locator('input').first().check();
    await el('save').click();
    await el('feedback').filter({hasText:'首选服务'}).waitFor();
    check(writes === 0, 'Incomplete configuration should not be submitted');
    await el('add').click();
    const kind = view.locator('.dk-kind'), name = view.locator('.dk-name');
    await kind.selectOption('logvar');
    check(await name.inputValue() === 'LogVar', 'Did not suggest provider name');
    check(await view.locator('.dk-token').getAttribute('placeholder') === '没有令牌可留空', 'Incorrect LogVar guidance');
    await name.fill('备用');
    await kind.selectOption('dandan');
    check(await name.inputValue() === '备用', 'Overwrote custom name');
    await el('providers').locator('.dk-quiet').click();
    await el('add').click();
    await view.locator('.dk-address').fill('http://misaka:7768');
    await view.locator('.dk-token').fill('demo-only');
    await el('save').click();
    await el('feedback').filter({hasText:'已保存'}).waitFor();
    check(writes === 1 && submitted.providers.length === 1 &&
        submitted.providers[0].kind === 'misaka' && submitted.providers[0].id === submitted.options.primary &&
        submitted.options.libraries.length === 1 && submitted.options.libraries[0] === sample.libraries[0].id &&
        submitted.options.enabled && submitted.options.webEnabled && submitted.options.autoSearch &&
        submitted.options.allowUserSearch && await el('welcome').isHidden(), 'Unexpected first-run payload');
};
