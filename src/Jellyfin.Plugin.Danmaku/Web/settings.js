const messages = {
    'season-uncertain': '请选与当前集号一致且来源明确的候选。结果不完整、编号冲突或缺少稳定标识时无法保存。',
    'non-regular': '仅有独立集号的普通剧集可使用本季规则。',
    'invalid-batch': '清单需包含 1 到 5,000 条有效记录。',
    'duplicate-item': '同一视频在清单里出现多次，请合并后再预检。',
    'provider-rate-limit': '服务限制了请求频率，请稍后再试。',
    'invalid-options': '请至少选择一个媒体库和一个可用的首选来源，并检查默认样式。',
    'busy': '正在处理其他请求，请稍后再试。',
    'invalid-provider': '请核对服务名称和基础地址。不要把令牌放进地址。',
    'provider-in-use': '已有分集或本季规则使用该来源，不能删除或改指其他服务器。请先停用或迁移绑定。',
    'new-token-required': '更换上游地址后需重新输入令牌。',
    'token-required': '请填写客户端调用令牌。',
    'invalid-token': '令牌格式无效，请移除额外空格和斜杠。',
    'provider-denied': '上游拒绝访问，请核对令牌和权限。',
    'source-expired': '接口或分集不存在，请核对地址和来源。',
    'provider-rejected': '服务返回错误，请检查令牌或上游配置。',
    'provider-format': '返回的内容不符合弹幕接口格式。',
    'provider-unavailable': '服务暂时不可达，请确认 Jellyfin 服务器能访问该地址。',
    'provider-timeout': '上游响应超时。',
    'stale': '配置已变更，请重新读取。',
    'invalid-binding': '分集资料已变化或来源不正确，请重新读取。',
    'outside-library': '该视频不在已选媒体库内。',
    'not-visible': '找不到可播放的单集或电影。请确认没有使用系列或季的 ID。',
    'write-failed': '保存失败。请检查持久目录权限与剩余空间。'
};
const states = { paused:'已暂停', bound:'已绑定', manual:'手动', calibrated:'已校准', deferred:'暂不匹配', hold:'保留待复核' };
const bridge = { ready:'Web 适配已就绪', disabled:'Web 弹幕未启用', 'emergency-stop':'服务端已紧急停用 Web 适配',
    'legacy-conflict':'检测到旧脚本。请确认接管旧版 Izumiko 脚本，或移除冲突标签。',
    'unsupported-web':'当前 Web 结构不匹配，已保留原页面。', 'web-unavailable':'无法读取播放器资源，已保留原页面。' };
const flags = ['enabled','webEnabled','replaceLegacy','autoSearch','seasonFoldersOnly','allowLocalXml','allowUserSearch'];
const params = [['opacity','不透明度 %',10,100],['area','显示区域 %',10,100],['fontSize','字号 px',12,64],
    ['travelSeconds','横穿屏幕秒数',3,20],['perSecond','每秒最多条数',1,60],['fixedSeconds','固定弹幕停留（秒）',1,12],['weight','字重',100,900]];
const uuid = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = bytes[6] & 15 | 64;
    bytes[8] = bytes[8] & 63 | 128;
    const v = [...bytes].map(x => x.toString(16).padStart(2,'0')).join('');
    return [v.slice(0,8),v.slice(8,12),v.slice(12,16),v.slice(16,20),v.slice(20)].join('-');
};
function option(target, text, value) { target.add(new Option(text, value)); }
function result(target, text, error = false) {
    target.textContent = text;
    target.classList.toggle('dk-error', error);
    target.classList.toggle('dk-ok', !error);
}
async function api(path, method = 'GET', body) {
    const client = window.ApiClient;
    const url = new URL(client.getUrl('Danmaku/Admin' + path), location.href);
    if (url.origin !== location.origin) throw Error('请通过本台 Jellyfin 提供的 Web 入口管理弹幕。');
    const headers = { 'Content-Type':'application/json' };
    client.setRequestHeaders(headers);
    const r = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body),
        credentials:'same-origin', cache:'no-store', redirect:'error' });
    const data = await r.json().catch(() => null);
    if (!r.ok || !data) throw Error(messages[data?.error] || ('请求失败 · HTTP ' + r.status));
    return data;
}
export default function (view) {
    const el = id => view.querySelector('[data-el="' + id + '"]');
    const pref = id => view.querySelector('[data-pref="' + id + '"]');
    let cfg, current, choices = [], batch, issuesToReview = [], dirty = false;
    function download(name, data) {
        const link = document.createElement('a');
        link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], {type:'application/json'}));
        link.download = name + '-' + new Date().toISOString().replace(/[:.]/g,'-') + '.private.json';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(link.href),30000);
    }
    function clearBatch() {
        batch = null;
        issuesToReview = [];
        el('apply').disabled = true;
        el('review').hidden = true;
        el('report').textContent = '';
    }
    const feedback = (msg, error) => result(el('feedback'),msg,error);
    function action(id, fn, out = el('feedback')) {
        el(id).addEventListener('click', async () => {
            el(id).disabled = true;
            try { await fn(); }
            catch (err) { result(out,err.message,true); }
            finally { el(id).disabled = id === 'apply' ? !batch : id === 'remove' ? !current?.binding : id === 'save' && (!cfg || !!cfg.fault); }
        });
    }
    for (const [key,title,min,max] of params) {
        const field = document.createElement('label');
        field.className = 'dk-col';
        field.textContent = title;
        const input = document.createElement('input');
        Object.assign(input, { type:'number', min, max, className:'dk-input' });
        input.dataset.pref = key;
        field.append(input);
        el('defaults').append(field);
    }
    function showLibraries(target, all, selected) {
        target.replaceChildren();
        for (const item of all) {
            const label = document.createElement('label');
            label.className = 'dk-check';
            const box = document.createElement('input');
            Object.assign(box, { type:'checkbox', value:item.id, checked:selected.includes(item.id) });
            label.append(box, document.createTextNode(item.name));
            target.append(label);
        }
    }
    const selectedLibraries = () => [...el('libraries').querySelectorAll('input:checked')].map(n => n.value);
    function providers() {
        return [...el('providers').children].map(card => card.value());
    }
    function syncPrimary(value = el('primary').value) {
        const list = el('primary');
        list.replaceChildren();
        for (const p of providers()) if (p.enabled) option(list, p.name || '未命名', p.id);
        if ([...list.options].some(x => x.value === value)) list.value = value;
    }
    const edited = () => { dirty = true; feedback('有未保存的设置'); };
    function card(p, fresh = false) {
        const box = document.createElement('div');
        box.className = 'dk-well';
        box.innerHTML = '<div class="dk-grid"><label class="dk-col">名称<input class="dk-input dk-name" maxlength="50"></label>' +
            '<label class="dk-col">类型<select class="dk-input dk-kind"><option value="misaka">御坂网络</option><option value="logvar">LogVar / danmu_api</option><option value="dandan">弹弹 play 兼容 API</option></select></label></div>' +
            '<div class="dk-grid" style="margin:.85em 0"><label class="dk-col">服务基础地址<input class="dk-input dk-address" autocomplete="off" placeholder="http://host:port"></label>' +
            '<label class="dk-col">客户端令牌<input class="dk-input dk-token" type="password" autocomplete="new-password" maxlength="1024"></label></div>' +
            '<div class="dk-top"><div class="dk-row"><label class="dk-check"><input class="dk-enabled" type="checkbox">启用</label><label class="dk-check"><input class="dk-clear" type="checkbox">清除令牌</label></div>' +
            '<div class="dk-row"><button type="button" class="dk-test">测试连接</button><button type="button" class="dk-quiet">移除</button></div></div><div class="dk-output" role="status"></div>';
        const q = name => box.querySelector('.dk-' + name);
        for (const k of ['name','kind','address']) q(k).value = p[k];
        q('enabled').checked = p.enabled;
        const names = { misaka:'御坂网络', logvar:'LogVar', dandan:'弹弹 play' };
        const hint = document.createElement('div');
        hint.className = 'dk-note';
        const help = () => {
            const kind = q('kind').value;
            q('address').placeholder = kind === 'misaka' ? 'http://misaka:7768' : 'https://danmu.example.org';
            q('token').placeholder = p.hasToken ? '已设置，留空保留' : kind === 'misaka' ? '御坂客户端令牌' : '没有令牌可留空';
            hint.textContent = kind === 'misaka' ? '御坂只使用已入库的分集。已有单集来源会直接读取，其他正片按片名和季集查找。' :
                kind === 'logvar' ? '将 LogVar 选为首选服务即可随播搜索。多个结果时，在播放器选一次作品和集数即可沿用到本季。' :
                '服务需支持分集搜索和按数字 ID 获取 JSON 弹幕。';
        };
        box.querySelector('.dk-grid').after(hint);
        help();
        let defaultName = fresh;
        q('name').oninput = () => { defaultName = false; };
        q('kind').onchange = () => {
            help();
            if (defaultName || !q('name').value.trim()) {
                defaultName = true;
                q('name').value = names[q('kind').value];
                syncPrimary();
            }
        };
        box.value = () => ({ id:p.id, name:q('name').value.trim(), kind:q('kind').value, address:q('address').value.trim(),
            enabled:q('enabled').checked, token:q('token').value || null, clearToken:q('clear').checked });
        q('test').onclick = async () => {
            q('test').disabled = true;
            result(q('output'),'正在验证…');
            try {
                const res = await api('/Providers/Test','POST',box.value());
                result(q('output'),res.version ? '已验证 · 御坂 ' + res.version : '搜索接口正常 · 示例返回 ' + res.count + ' 组结果');
            } catch (err) { result(q('output'),err.message,true); }
            finally { q('test').disabled = false; }
        };
        q('quiet').onclick = () => { box.remove(); syncPrimary(); edited(); };
        box.oninput = () => { result(q('output'),''); syncPrimary(); };
        const tag = document.createElement('details');
        tag.className = 'dk-note dk-break';
        const summary = document.createElement('summary');
        summary.textContent = '查看来源 ID';
        tag.append(summary, document.createTextNode(p.id));
        box.append(tag);
        el('providers').append(box);
    }
    function paint(data) {
        cfg = data;
        dirty = false;
        el('version').textContent = 'v' + cfg.version;
        el('count').textContent = cfg.count.toLocaleString() + ' 个视频记录';
        el('health').textContent = cfg.fault ? '无法读取持久数据，已保留原文件。请检查密钥和目录权限。' : bridge[cfg.web] || cfg.web;
        el('health').classList.toggle('dk-alert', !!cfg.fault || !['ready','disabled'].includes(cfg.web));
        el('welcome').hidden = cfg.providers.length > 0 || !!cfg.fault;
        flags.forEach(k => el(k).checked = cfg.options[k]);
        if (!cfg.providers.length && cfg.revision===0 && !cfg.fault) {
            el('autoSearch').checked = el('allowUserSearch').checked = true;
        }
        showLibraries(el('libraries'),cfg.libraries,cfg.options.libraries);
        el('providers').replaceChildren();
        el('manualProvider').replaceChildren();
        for (const p of cfg.providers) {
            card(p);
            if (p.enabled) option(el('manualProvider'),p.name,p.id);
        }
        syncPrimary(cfg.options.primary);
        for (const k of Object.keys(cfg.options.defaults)) {
            if (pref(k)) pref(k)[typeof cfg.options.defaults[k] === 'boolean' ? 'checked' : 'value'] = cfg.options.defaults[k];
        }
        if (!cfg.options.defaults.showFixed) pref('showTop').checked = pref('showBottom').checked = false;
        for (const field of view.querySelectorAll('[data-origin]'))
            field.checked = !!(cfg.options.defaults.blockOrigins & Number(field.dataset.origin));
        el('states').textContent = Object.entries(cfg.states).map(([k,v]) => (states[k]||k)+' '+v).join(' · ') || '暂无手动指定的分集。普通剧集可自动匹配。';
        el('save').disabled = !!cfg.fault;
        el('itemEdit').hidden = true;
        current = null;
        clearBatch();
        el('exportReport').textContent = '';
        feedback('配置版本 ' + cfg.revision);
    }
    async function load() { paint(await api('')); }
    view.addEventListener('viewshow', async () => {
        try {
            await load();
            const id = new URLSearchParams(location.hash.split('?')[1] || '').get('itemId');
            if (id && /^[a-f0-9]{32}$/i.test(id)) {
                el('mapping').open = true;
                el('itemId').value = id;
                await lookup();
                el('mapping').scrollIntoView({block:'center'});
            }
        } catch (e) { feedback(e.message,true); }
    });
    view.addEventListener('viewhide', () => view.querySelectorAll('.dk-token').forEach(n => n.value = ''));
    view.addEventListener('input', e => {
        if (e.target.closest('details') && !e.target.matches('[data-pref],[data-origin]')) return;
        edited();
    });
    action('reload', load);
    action('add', () => { card({ id:uuid(), name:'御坂网络', kind:'misaka', address:'', enabled:true }, true); syncPrimary(); edited(); });
    action('save', async () => {
        const opt = { ...cfg.options, defaults:{ ...cfg.options.defaults }, libraries:selectedLibraries(),
            primary:el('primary').value || '00000000-0000-0000-0000-000000000000' };
        for (const k of flags) opt[k] = el(k).checked;
        if (opt.enabled && opt.libraries.length===0) throw Error('请至少选一个媒体库。');
        if (opt.enabled && !providers().some(p => p.enabled && p.id === opt.primary))
            throw Error('请添加并启用至少一个弹幕服务，然后选为首选服务。');
        for (const input of view.querySelectorAll('[data-pref]')) {
            opt.defaults[input.dataset.pref] = input.type === 'checkbox' ? input.checked :
                input.type === 'number' || input.dataset.pref === 'outline' ? Number(input.value) : input.value;
        }
        opt.defaults.blockOrigins = [...view.querySelectorAll('[data-origin]:checked')].reduce((bits,n)=>bits|Number(n.dataset.origin),0);
        opt.defaults.showFixed = opt.defaults.showTop || opt.defaults.showBottom;
        if (!pref('typeface').checkValidity()) throw Error('字体名称限 80 个字，可用中英文、数字、空格、下划线和短横线。');
        const payload = { revision:cfg.revision, options:opt, providers:providers() };
        feedback('正在核验变更并保存…');
        paint(await api('','PUT',payload));
        feedback('已保存 · 版本 ' + cfg.revision);
    });
    function resetChoices() {
        choices = [];
        el('choices').replaceChildren();
        option(el('choices'),'保留原有来源','');
        el('episodeId').value = '';
    }
    function providerFields() {
        el('misakaId').hidden = !cfg.providers.some(p=>p.id===el('manualProvider').value && p.kind==='misaka');
        el('episodeId').value = '';
    }
    el('manualProvider').onchange = () => { resetChoices(); providerFields(); };
    el('keyword').oninput = resetChoices;
    el('itemId').oninput = () => { current = null; el('itemEdit').hidden = true; };
    async function lookup() {
        const id = el('itemId').value.match(/[a-f\d]{8}(?:-?[a-f\d]{4}){3}-?[a-f\d]{12}/i)?.[0];
        if (!id) throw Error('请输入视频详情链接或视频 ID');
        current = null;
        el('itemEdit').hidden = true;
        const originalInput = el('itemId').value;
        const data = await api('/Items/' + id);
        if (el('itemId').value !== originalInput) return;
        current = data;
        el('autoResult').textContent = '';
        cfg.bindingRevision = data.revision;
        resetChoices();
        const b = data.binding;
        const suspended = b?.paused || b?.state === 'deferred';
        el('defer').textContent = suspended ? '恢复本集弹幕' : '暂停本集弹幕';
        el('remove').disabled = !b;
        el('pauseNote').textContent = b?.paused ? '已暂停。原有来源和延时仍然保留，恢复后生效。' :
            b?.state === 'deferred' ? '此集暂无绑定。恢复会重新允许普通剧集自动匹配，也可直接指定来源。' :
            '暂停可保留本集来源和延时。解除绑定会移除记录，普通剧集将重新允许自动匹配。';
        if (data.changed) el('pauseNote').textContent = '视频指纹已变化。请重新选择分集，或解除原有绑定。';
        const position = data.media.season == null ? '电影' : 'S'+String(data.media.season).padStart(2,'0')+'E'+String(data.media.episode).padStart(2,'0');
        el('itemInfo').textContent = [data.title,position,data.name===data.title?'':data.name,b?.paused ? '已暂停' : '',b ? (states[b.state]||b.state) : '未绑定',
            (b?.sources || []).map(s => s.title || s.episodeId).join(' / ')].filter(Boolean).join(' · ');
        el('keyword').value = b?.sources[0]?.keyword || data.rule?.keyword || data.title;
        el('offset').value = (b?.offsetMs || 0)/1000;
        el('manualProvider').value = b?.sources[0]?.providerId || data.rule?.providerId || cfg.options.primary;
        providerFields();
        el('seasonPanel').hidden = !data.canSetSeason;
        el('clearSeason').hidden = !data.rule;
        const provider = cfg.providers.find(p => p.id === data.rule?.providerId);
        el('seasonInfo').textContent = data.rule ?
            ['本季已指定',provider?.name,data.rule.name,data.rule.track,data.rule.libraryEpisodes ?
                '已记住 '+Object.keys(data.rule.libraryEpisodes).length+' 集' : '以第 '+data.rule.index+' 集核对'].filter(Boolean).join(' · ') :
            '本季未指定来源，使用首选服务。';
        el('itemEdit').hidden = false;
    }
    action('lookup',lookup,el('itemInfo'));
    action('autoPreview',async () => {
        requireSaved();
        if (!current) throw Error('请重新读取本集。');
        const item = current;
        result(el('autoResult'),'正在核对自动匹配条件…');
        const data = await api('/Items/'+item.media.itemId+'/AutoMatch');
        if (current !== item) return;
        const reasons = {
            'auto-disabled':'没有启用自动匹配', 'season-unavailable':'本季来源已变化或本集无唯一候选',
            'non-regular':'仅自动匹配普通剧集',
            'season-mismatch':'目录季号与 Jellyfin 不符', 'season-folder-required':'没有匹配季号的季目录',
            'not-in-library':'请先在御坂收录本集，或在播放器改选其他服务', 'no-unique-match':'没有唯一的同名同季同集结果'
        };
        const detail = data.episodeId ? (data.status==='season-matched'?'本季规则':'唯一候选')+' · '+data.provider+' '+data.episodeId : reasons[data.status] || data.status;
        const suffix = !data.existing?'':data.same?' · 已在本集来源中':' · 保留当前记录';
        result(el('autoResult'),detail + suffix);
    },el('autoResult'));
    action('search',async () => {
        resetChoices();
        requireSaved();
        const key = el('keyword').value.trim();
        const originalItem = current;
        const p = el('manualProvider').value;
        const data = await api('/Search?providerId='+encodeURIComponent(p)+'&keyword='+encodeURIComponent(key));
        if (el('manualProvider').value !== p || current !== originalItem || el('keyword').value.trim() !== key) return;
        choices = data;
        const misaka = cfg.providers.find(v => v.id === p)?.kind === 'misaka';
        for (const [i,c] of data.entries()) {
            const unavailable = misaka && c.inLibrary !== true;
            const reason = misaka && c.inLibrary === false ? ' · 未入库' : unavailable ? ' · 无法确认入库' : '';
            const entry = new Option(c.name+' · '+c.episode+reason,String(i));
            entry.disabled = unavailable;
            el('choices').add(entry);
        }
        if (misaka && data.length && !data.some(c => c.inLibrary === true))
            result(el('itemInfo'),'没有已入库的候选。请在御坂确认入库状态或改用其他服务。',true);
        if (!data.length) result(el('itemInfo'),'没有候选分集。',true);
    },el('itemInfo'));
    function requireSaved() { if (dirty) throw Error('请先保存上面的服务设置。'); }
    async function changeSeason(remove) {
        requireSaved();
        const item = current;
        if (!item?.canSetSeason) throw Error(messages['non-regular']);
        const url = '/Items/'+item.media.itemId+'/Season';
        let res;
        if (remove) {
            if (!window.confirm('移除本季规则并恢复首选服务自动匹配？已有分集记录保持不变。')) return;
            res = await api(url+'?revision='+cfg.revision,'DELETE');
        } else {
            const c = choices[el('choices').value];
            const provider = cfg.providers.find(p => p.id === c?.source.providerId);
            if (!provider || c.index !== item.media.episode || (provider.kind==='misaka' && c.inLibrary!==true))
                throw Error(messages['season-uncertain']);
            if (!window.confirm('确认本季沿用 '+provider.name+' 的 '+c.name+' '+c.episode+' 所属来源？开启自动匹配后，未绑定集会自动向该服务查询“'+c.source.keyword+'”。已有分集记录保持不变。')) return;
            res = await api(url,'PUT',{ revision:cfg.revision, name:c.name, ...c.source });
        }
        cfg.revision = res.revision;
        clearBatch();
        if (current === item) await lookup();
        feedback(remove ? '本季规则已移除' : '已保存本季规则');
    }
    action('setSeason',() => changeSeason(false),el('seasonInfo'));
    action('clearSeason',() => changeSeason(true),el('seasonInfo'));
    async function update(mode) {
        requireSaved();
        if (!current) throw Error('请重新读取本集。');
        const b = current.binding;
        let sources = b?.sources || [];
        let paused = b?.paused || false;
        const toggle = mode === 'toggle';
        const episode = el('episodeId').value.trim();
        const choice = el('choices').value;
        if (current.changed && mode !== 'remove') {
            if (toggle || (!episode && choice === '')) throw Error('视频已更换。请重新选择对应来源。');
            paused = false;
        }
        if (mode === 'manual') {
            if (b?.state === 'calibrated' && (episode || choice !== '') &&
                !window.confirm('这集已经校准。更换来源将不再使用原有校准绑定，确认继续？')) return;
            if (episode && choice !== '') throw Error('请在候选分集和直接输入 ID 中选择一种方式。');
            if (episode) {
                if (cfg.providers.find(p => p.id === el('manualProvider').value)?.kind !== 'misaka') throw Error('直接填入仅适用于御坂分集 ID');
                sources = [{ providerId:el('manualProvider').value, episodeId:episode }];
            } else if (choice !== '') {
                if (el('choices').selectedOptions[0]?.disabled) throw Error('请选择已入库的分集。');
                sources = [choices[Number(choice)].source];
            } else if (!sources.length) throw Error('请指定弹幕来源。');
            else mode = b.state === 'deferred' ? 'manual' : b.state;
        } else if (toggle) {
            if (!b) mode = 'deferred';
            else if (b.state === 'deferred') mode = 'remove';
            else { mode = b.state; paused = !paused; }
        }
        if (!toggle && mode === 'manual' && (episode || choice !== '') && b?.sources?.length > 1 &&
            !window.confirm('这会用一个分集替换本集的多源列表。确认替换？')) return;
        const details = (episode || choice !== '') ?
            (paused ? '本集仍将保持暂停。' : '') +
            (Number(el('offset').value) ? '将使用当前延时 '+el('offset').value+' 秒。' : '') : '';
        const prompt = toggle ? (b?.paused || b?.state === 'deferred' ? '是否为所有能播放本集的用户恢复弹幕？' :
            '暂停本集默认弹幕并保留原有绑定？未保存的输入不会生效。') : mode === 'remove' ?
            '确认解除共享绑定？保存的来源和延时将被移除。' : details+'此操作会更新本集共享绑定，是否继续？';
        if ((b || toggle) && !window.confirm(prompt)) return;
        if (!toggle && !el('offset').checkValidity()) throw Error('请检查延时范围。');
        const offsetMs = toggle ? b?.offsetMs || 0 : Math.round(Number(el('offset').value)*1000);
        const row = { ...current.media, state:mode, sources, paused, offsetMs, note:b?.note || '' };
        await api('/Items/'+current.media.itemId,'PUT',{ revision:current.revision, items:[row] });
        await lookup();
        feedback('本集绑定已更新');
    }
    for (const [k,mode] of [['bind','manual'],['defer','toggle'],['remove','remove']]) action(k,() => update(mode),el('itemInfo'));
    el('file').onchange = clearBatch;
    action('export',async () => {
        requireSaved();
        const out = el('exportReport');
        result(out,'正在核对媒体指纹…');
        const data = await api('/Bindings/Export');
        const skipped = Object.values(data.skipped).reduce((a,b)=>a+b,0);
        if (data.items.length) download('danmaku-bindings',data);
        result(out,'已导出 '+data.items.length+' 条 · 跳过 '+skipped+' 条'+(skipped?' · '+JSON.stringify(data.skipped):''),!!skipped);
    },el('exportReport'));
    action('review',() => download('danmaku-review',issuesToReview),el('report'));
    action('preview', async () => {
        requireSaved();
        clearBatch();
        const file = el('file').files[0];
        if (!file || file.size > 8000000) throw Error('请选择小于 8 MB 的 JSON 清单。');
        const obj = JSON.parse(await file.text());
        if (file !== el('file').files[0]) return;
        if (!Array.isArray(obj.items) || !obj.items.length || obj.items.length>5000) throw Error(messages['invalid-batch']);
        const candidate = { revision:cfg.bindingRevision, items:obj.items };
        result(el('report'),'正在按库与指纹核对…');
        const report = await api('/Bindings/Preview','POST',candidate);
        if (file !== el('file').files[0]) return;
        const issues = report.skipped.length;
        issuesToReview = report.skipped;
        el('review').hidden = !issues;
        result(el('report'),'新增 '+report.count+' · 已存在 '+report.unchanged+' · 待确认 '+issues +
            (issues ? ' · '+report.skipped.slice(0,3).map(x=>x.itemId+' '+x.reason).join(' / ') : ''),!!issues);
        if (!issues && report.count) { batch = candidate; el('apply').disabled = false; }
    },el('report'));
    action('apply', async () => {
        requireSaved();
        if (!batch) return;
        const resultData = await api('/Bindings/Apply?configRevision='+cfg.revision,'POST',batch);
        if (!resultData.applied) throw Error('媒体数据已发生变化，请重新预检。');
        await load();
        result(el('report'),'已写入 '+resultData.count+' 条新绑定。');
    },el('report'));
}
