// Optional renderer. The factory invokes mount only after this file has loaded.
// Playback failures must never propagate into Jellyfin's event dispatcher.
(() => {
    'use strict';
    const mount = Symbol.for('jf.danmaku.web.mount.v1');
    if (window[mount]) return;
    const instance = Symbol.for('jf.danmaku.web.active.v1');
    const $ = (parent, css) => parent.querySelector(css);
    const idOf = value => String(value || '').replace(/-/g, '').toLowerCase();
    const errors = {
        'season-uncertain':'同一来源里没有唯一对应的集数，请核对作品和集号',
        'not-in-library':'御坂还没有收录本集，可以在来源页改选其他服务',
        'invalid-video':'请填完整 B 站视频链接、BV 号或 ep 号', 'multi-part':'多分 P 请用 B 站直读，并在 BV 号后写明 ?p=序号',
        'bv-only':'直读只支持 BV 投稿，番剧 ep 号请选择 LogVar 加载', 'invalid-part':'分 P 序号无效，请核对链接',
        'bili-unavailable':'B 站没有返回可用视频信息，请核对链接或稍后再试',
        'invalid-keyword':'请填写片名，不能输入网址', 'invalid-preferences':'请检查字体名称和设置范围',
        'stale':'配置已更新，请刷新后重试', 'temporary':'该候选没有弹幕',
        'unbound':'这集还没有确认的弹幕来源', 'media-changed':'视频已更换，需重新核对绑定',
        'auto-disabled':'尚未指定本集来源', 'season-unavailable':'本季指定来源暂时无法唯一匹配本集',
        'non-regular':'电影、特别篇和合并集等需要手动选择来源',
        'season-mismatch':'季目录与剧集编号不符', 'season-folder-required':'本集不在指定的季目录内',
        'no-unique-match':'没有唯一匹配，请手动选择来源',
        'paused':'管理员已暂停本集默认弹幕', 'deferred':'这集已暂停匹配', 'alternate-media':'当前为其他视频版本，已暂停自动加载',
        'provider-denied':'弹幕服务拒绝访问', 'provider-disabled':'服务已停用', 'provider-rate-limit':'上游繁忙，请稍后再试',
        'provider-timeout':'弹幕服务超时', 'provider-unavailable':'暂时无法连接弹幕服务',
        'provider-format':'返回内容无法解析', 'source-expired':'分集标识已失效，请重新选择',
        'empty':'这个来源没有弹幕', 'local-missing':'没有可用的同名 XML',
        'local-unreadable':'无法读取本地 XML', 'ticket-expired':'候选已过期，请重新搜索',
        'try-later':'稍后重新搜索', 'playback-unavailable':'弹幕服务已停用或当前账号没有播放权限', 'user-required':'请先登录 Jellyfin',
        'outside-library':'当前媒体库没有启用弹幕', 'not-visible':'无法读取该视频',
        'response-too-large':'弹幕数量超出限制', 'busy':'弹幕服务繁忙，请重试'
    };
    const style = [
        '.jfdk-layer{position:absolute;pointer-events:none;z-index:1;overflow:hidden;contain:strict;}',
        '.jfdk-layer>span{position:absolute;top:0;left:0;white-space:pre;line-height:1.3;font-weight:inherit;font-style:inherit;',
        'font-family:inherit;will-change:transform;text-shadow:inherit}',
        '.jfdk-btn{display:inline-flex;align-items:center;justify-content:center;cursor:pointer;border:0;',
        'background:none;color:inherit;position:relative;margin:0 .2em;padding:.42em;font-size:inherit}',
        '.jfdk-btn>span{border:2px solid currentColor;border-radius:5px;line-height:1.15;padding:.05em .17em;font-weight:700;font-size:1.02em}',
        '.jfdk-btn[data-on="true"]{color:#6ae7d8}.jfdk-btn:hover{color:#fff}.jfdk-btn:focus-visible{outline:2px solid #6ae7d8}',
        `.jfdk-panel {
            position:fixed;bottom:clamp(3.6rem,12vh,8rem);right:clamp(.5rem,3vw,3rem);
            display:flex;flex-direction:column;width:min(24rem,94vw);max-height:min(79vh,43rem);
            overflow:auto;box-sizing:border-box;font:15px/1.48 system-ui,"Microsoft YaHei",sans-serif;
            padding:.9rem 1rem;border:1px solid #ffffff26;border-radius:16px;background:#101b26fa;
            box-shadow:0 14px 44px #0008;color:#edf4fb;z-index:100000;overscroll-behavior:contain;
            color-scheme:dark;scrollbar-width:thin;overflow-wrap:anywhere;text-align:left
        }
        .jfdk-panel[hidden],.jfdk-panel [hidden]{display:none!important}
        .jfdk-panel *{box-sizing:border-box;min-width:0}
        .jfdk-panel .dk-flex,.jfdk-panel label{display:flex;align-items:center;gap:.45rem}
        .jfdk-panel .dk-flex{justify-content:space-between;flex-wrap:wrap}
        .jfdk-panel .dk-head{flex-wrap:nowrap}
        .jfdk-panel .dk-head strong{font-size:1.12em;margin-right:auto}
        .jfdk-panel label{margin:.3em 0}
        .jfdk-panel .dk-stack{display:block}
        .jfdk-panel .dk-status,.jfdk-panel .dk-hint,.jfdk-panel small{font-size:13px;line-height:1.5;color:#a7bbcd}
        .jfdk-panel .dk-status{margin:.12em 0 .7em;color:#88e7db}
        .jfdk-panel .dk-hint,.jfdk-panel [data-a=notice]:not(:empty){display:block;margin-top:.6em}
        .jfdk-panel .dk-item{font-size:14px;font-weight:600}
        .jfdk-panel .dk-body{overflow:auto;flex:1 1 auto;min-height:0;overscroll-behavior:contain;scrollbar-width:thin;padding:.7rem .25rem .25rem}
        .jfdk-panel .dk-body+.dk-hint{flex:none}
        .jfdk-panel .dk-slider{display:grid;grid-template-columns:4.6em 1fr 3.3em;gap:.45em;font-size:.93em;margin:.68rem 0}
        .jfdk-panel :is(button,textarea,select,input[type=text],input[type=search],input[type=number]){
            font:inherit;color:#f3f8fa;background:#223346;border:1px solid #ffffff20;border-radius:8px;
            padding:.42em .58em;line-height:1.35;min-height:2.3em
        }
        .jfdk-panel button,.jfdk-panel summary{cursor:pointer}
        .jfdk-panel button:hover{background:#345160}
        .jfdk-panel button:disabled{cursor:default;opacity:.5}
        .jfdk-panel :focus-visible{outline:2px solid #73e1cf;outline-offset:1px}
        .jfdk-panel :is(select,textarea,input[type=text],input[type=search]){display:block;width:100%;margin:.32em 0 .48em}
        .jfdk-panel select{text-overflow:ellipsis}
        .jfdk-panel input{accent-color:#5fdecf}
        .jfdk-panel input[type=checkbox]{width:1.05em;height:1.05em;margin:0}
        .jfdk-panel input[type=range]{width:100%;min-width:0;margin:0;cursor:pointer}
        .jfdk-panel output{font-variant-numeric:tabular-nums;color:#ace5df;text-align:right}
        .jfdk-panel .dk-pair,.jfdk-panel .dk-inputrow,.jfdk-panel .dk-shift,.jfdk-panel .dk-tabs{
            display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:.3rem .48rem;align-items:center
        }
        .jfdk-panel .dk-shift{grid-template-columns:auto 1fr auto auto;font-size:14px;gap:.3rem}
        .jfdk-panel .dk-shift label{gap:.24rem}
        .jfdk-panel .dk-shift input{width:100%;text-align:center;appearance:textfield;padding:.4em .1em}
        .jfdk-panel .dk-shift input::-webkit-inner-spin-button{appearance:none}
        .jfdk-panel .dk-inputrow{grid-template-columns:1fr auto;margin-top:.48em}
        .jfdk-panel .dk-inputrow input{margin:0}
        .jfdk-panel .dk-preview{border-radius:8px;text-align:center;margin:.6rem 0;padding:.7rem;background:#090f18;overflow:hidden}
        .jfdk-panel .dk-group{border-top:1px solid #ffffff20;margin-top:.68rem;padding-top:.6rem}
        .jfdk-panel .dk-tabs{grid-template-columns:repeat(4,minmax(0,1fr));background:#0b131d;border-radius:10px;padding:3px;gap:3px}
        .jfdk-panel .dk-tabs button,.jfdk-panel .dk-plain{border:0;background:transparent;color:#b8cbdb}
        .jfdk-panel .dk-tabs button[aria-selected=true]{color:#8beada;background:#213c43;font-weight:600}
        .jfdk-panel button.dk-strong{background:#71dfce;color:#0a2526;font-weight:600}
        .jfdk-panel button.dk-strong:hover{background:#92ecdc}
        .jfdk-panel .dk-bottom{font-size:14px;gap:.2rem}
        .jfdk-panel .dk-bottom button{padding-inline:.45em}
        .jfdk-panel [data-a=apply],.jfdk-panel [data-a=reuse]{width:100%}
        .jfdk-panel [data-a=reuse]{margin-top:.4em}
        .jfdk-panel a,.jfdk-panel [data-a=notice]{color:#92dfd3}
        .jfdk-panel [data-a=searchNote][data-error=true]{color:#ffbf98}
        @media(max-height:520px){
            .jfdk-panel{max-height:96vh;bottom:2vh;font-size:13px;padding:.45rem .65rem}
            .jfdk-panel .dk-group{padding-top:.35rem;margin-top:.35rem}
            .jfdk-panel .dk-status{margin-bottom:.3em}
            .jfdk-panel .dk-body{padding-top:.4rem}
        }`
    ].join('');

    async function call(api, path, signal, method = 'GET', body) {
        const url = new URL(api.getUrl('Danmaku/' + path), location.href);
        if (url.origin !== location.origin || !api.getCurrentUserId()) throw Error('user-required');
        const headers = { Accept:'application/json' };
        if (body !== undefined) headers['Content-Type'] = 'application/json';
        api.setRequestHeaders(headers);
        const r = await fetch(url, { method, headers, signal, cache:'no-store', credentials:'same-origin', redirect:'error',
            body:body === undefined ? undefined : JSON.stringify(body) });
        const data = await r.json().catch(() => null);
        if (!r.ok || !data) throw Error(data?.error || 'server-error');
        return data;
    }

    const clamp = (n,lo,hi) => Math.max(lo,Math.min(hi,n));
    function lowerBound(rows,time) {
        let left=0, right=rows.length;
        while (left<right) {
            const mid = (left+right)>>>1;
            if (rows[mid].time < time) left=mid+1;
            else right=mid;
        }
        return left;
    }

    class Renderer {
        constructor(video, streamOffset, preferences) {
            this.video = video;
            this.streamOffset = streamOffset;
            this.measure = document.createElement('canvas').getContext('2d');
            this.convert = text => text;
            this.seen = new Set();
            this.frameCount = 0;
            this.pref = preferences;
            this.rows = [];
            this.active = [];
            this.lanes = [];
            this.offset = 0;
            this.layer = document.createElement('div');
            this.layer.className = 'jfdk-layer';
            this.layer.setAttribute('aria-hidden','true');
            video.parentElement.append(this.layer);
            this.play = this.play.bind(this);
            this.pause = this.pause.bind(this);
            this.reset = this.reset.bind(this);
            this.resize = this.resize.bind(this);
            this.paint = this.paint.bind(this);
            this.observer = new ResizeObserver(this.resize);
            this.observer.observe(video);
            this.handlers = { playing:this.play, pause:this.pause, waiting:this.pause, ended:this.pause,
                seeking:this.reset, seeked:this.reset, ratechange:this.play, loadedmetadata:this.resize, resize:this.resize };
            for (const [name,fn] of Object.entries(this.handlers)) video.addEventListener(name, fn);
            document.addEventListener('visibilitychange',this.reset);
            this.resize();
        }
        resize() {
            const v=this.video, bounds=v.getBoundingClientRect(), parent=v.parentElement?.getBoundingClientRect();
            if (!parent || !bounds.width || !bounds.height) return;
            const ratio = v.videoWidth && v.videoHeight ? v.videoWidth/v.videoHeight : bounds.width/bounds.height;
            this.width = Math.min(bounds.width,bounds.height*ratio);
            this.height = Math.min(bounds.height,bounds.width/ratio);
            Object.assign(this.layer.style,{
                width:this.width+'px', height:this.height+'px',
                left:bounds.left-parent.left+(bounds.width-this.width)/2+'px',
                top:bounds.top-parent.top+(bounds.height-this.height)/2+'px'
            });
            this.reset();
        }
        clear() {
            this.layer.replaceChildren();
            this.active=[];
            this.lanes=[];
            this.last=NaN;
        }
        reset() {
            this.pause();
            this.clear();
            this.blocked=this.pref.blocked.toLowerCase().split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
            this.layer.style.opacity=String(this.pref.opacity/100);
            this.font=clamp(this.pref.fontSize*(this.width < 640 ? .78 : 1),12,64);
            const fallback='"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif';
            const family=this.pref.typeface?.trim();
            const face=family && /^[\p{L}\p{Nd} _-]{1,80}$/u.test(family) ? '"'+family+'",'+fallback : fallback;
            this.layer.style.font=(this.pref.italic?'italic ':'')+this.pref.weight+' '+this.font+'px '+face;
            if (this.measure) this.measure.font=this.layer.style.font;
            this.layer.style.textShadow=['none','0 1px 3px #000,1px 0 1px #000,-1px 0 1px #000,0 -1px 1px #000',
                '-1px -1px #000,1px -1px #000,-1px 1px #000,1px 1px #000,0 1px 2px #000'][this.pref.outline];
            this.step=Math.ceil(this.font*1.4);
            this.capacity=Math.max(1,Math.floor(this.height*this.pref.area/100/this.step));
            this.index=0;
            this.window=-1;
            this.budget=0;
            this.nextLane=0;
            if (this.video.readyState>=2 && !this.video.seeking && this.rows.length && this.pref.enabled && !document.hidden)
                this.paint();
        }
        play() {
            if (!this.raf && !this.gone && this.rows.length && this.pref.enabled && !document.hidden && !this.video.paused && !this.video.seeking)
                this.raf=requestAnimationFrame(this.paint);
        }
        pause() {
            cancelAnimationFrame(this.raf);
            this.raf=0;
        }
        paint() {
            this.raf=0;
            if (this.gone || !this.video.isConnected || !this.pref.enabled || this.video.seeking || document.hidden) return;
            try {
                // playbackManager.currentTime() snapshots timeupdate (~4 Hz). Use the
                // media clock for motion, including playbackRate, stalls and seeking.
                const t=this.video.currentTime+this.streamOffset()-this.offset;
                this.frameCount++;
                if (Number.isFinite(t) && this.width>0) {
                    if (!Number.isFinite(this.last) || t<this.last-.05 || t>this.last+.9) {
                        this.clear();
                        const from = t-Math.max(this.pref.travelSeconds,this.pref.fixedSeconds);
                        this.index=Math.max(lowerBound(this.rows,from),lowerBound(this.rows,t+.00001)-1200);
                        this.window=-1;
                    }
                    const rebuild=!Number.isFinite(this.last);
                    this.last=t;
                    let scanned=0;
                    while (this.index<this.rows.length && this.rows[this.index].time<=t) {
                        if (!rebuild && ++scanned>100) { this.index=lowerBound(this.rows,t+.00001); break; }
                        const row=this.rows[this.index++];
                        const second=Math.floor(row.time);
                        if (this.window!==second) {
                            this.window=second;
                            this.budget=this.pref.perSecond;
                            this.seen.clear();
                        }
                        if (!this.budget) {
                            this.index=lowerBound(this.rows,Math.min(second+1,t+.00001));
                            continue;
                        }
                        if (this.spawn(row,t)) this.budget--;
                    }
                    for (let i=this.active.length-1;i>=0;i--) {
                        const line=this.active[i], age=t-line.start;
                        if (age>=line.life) { line.node.remove(); this.active.splice(i,1); continue; }
                        const x=line.fixed ? (this.width-line.width)/2 :
                            line.reverse ? -line.width+age*line.speed : this.width-age*line.speed;
                        if (!line.fixed || !line.node.style.transform) line.node.style.transform='translate3d('+x.toFixed(3)+'px,'+line.y+'px,0)';
                    }
                }
                this.play();
            } catch { this.clear(); }
        }
        spawn(row, now) {
            const p=this.pref, fixed=row.mode===4 || row.mode===5, reverse=row.mode===6;
            const life=fixed ? p.fixedSeconds : p.travelSeconds;
            if (now-row.time>=life || (row.origin & p.blockOrigins) ||
                (row.mode===4 ? !p.showBottom : row.mode===5 ? !p.showTop : reverse ? !p.showReverse : !p.showScroll))
                return false;
            const source=row.text.replace(/[\r\n]/g,' ').slice(0,160);
            const text=this.convert(source);
            if (this.blocked.length) {
                const lower=text.toLowerCase(), original=source.toLowerCase();
                if (this.blocked.some(x=>lower.includes(x)||original.includes(x))) return false;
            }
            if (p.deduplicate && this.seen.has(text)) return false;
            if (this.active.length>=240) return false;
            const width=Math.ceil(this.measure?.measureText(text).width ?? text.length*this.font)+2;
            if (width<=2 || width>this.width*2.4) return false;
            const speed=(this.width+width)/life, start=row.time;
            for (let i=0;i<this.capacity;i++) {
                const n=p.avoidOverlap ? i : this.nextLane%this.capacity;
                const slot=row.mode===4 ? this.capacity-n-1 : n, previous=this.lanes[slot];
                if (p.avoidOverlap && previous && start<previous.end) {
                    if (fixed || previous.fixed || reverse!==previous.reverse) continue;
                    const gap=(start-previous.start)*previous.speed-previous.width;
                    if (gap<18+Math.max(0,speed-previous.speed)*(previous.end-start)) continue;
                }
                const node=document.createElement('span');
                node.textContent=text;
                node.style.color=p.monochrome ? '#fff' : '#'+row.color.toString(16).padStart(6,'0');
                if (p.outline && !p.monochrome && row.color===0) node.style.textShadow='0 0 2px white,0 1px white';
                this.layer.append(node);
                const line={ node, fixed, reverse, start, life, end:start+life, speed, width, y:this.step*slot };
                this.lanes[slot]=line;
                this.active.push(line);
                this.seen.add(text);
                this.nextLane++;
                return true;
            }
            return false;
        }
        destroy() {
            this.gone=true;
            this.pause();
            this.observer.disconnect();
            for (const [name,fn] of Object.entries(this.handlers)) this.video.removeEventListener(name,fn);
            document.removeEventListener('visibilitychange',this.reset);
            this.layer.remove();
            this.rows=[];
            this.active=[];
        }
    }

    const sliders=[
        ['opacity','不透明度',10,100,5,'%','style'],['fontSize','字号',12,64,1,'px','style'],
        ['weight','字重',100,900,50,'','style'],['area','显示区域',10,100,5,'%','display'],
        ['travelSeconds','横穿用时',3,20,1,'秒','display'],['fixedSeconds','固定停留',1,12,1,'秒','display'],
        ['perSecond','每秒上限',1,60,1,'条','display']
    ];
    const dictionaries=new Map();
    function buildConverter(data) {
        const lookup=new Map();
        const lengths=new Map();
        for (const line of (data.phrases+'\n'+data.characters).split('\n')) {
            const [key,values]=line.split('\t');
            if (!key || !values) continue;
            lookup.set(key,values.split(' ')[0]);
            lengths.set(key[0],Math.max(lengths.get(key[0]) || 0,key.length));
        }
        return input=>{
            let result='';
            for (let i=0;i<input.length;) {
                let n=Math.min(lengths.get(input[i]) || 1,input.length-i);
                while (n>1 && !lookup.has(input.slice(i,i+n))) n--;
                const key=input.slice(i,i+n);
                result+=lookup.get(key) ?? key;
                i+=n;
            }
            return result;
        };
    }
    const normalizePrefs = p => ({...p,showTop:p.showFixed && p.showTop,showBottom:p.showFixed && p.showBottom});
    const createPanel = () => {
        const el = document.createElement('section');
        el.className='jfdk-panel';
        el.hidden=true;
        el.role='dialog';
        el.setAttribute('aria-label','在线弹幕');
        el.innerHTML=`
        <div class="dk-head dk-flex"><strong>在线弹幕</strong>
          <label><input data-f="enabled" type="checkbox">开启</label>
          <button data-a="close" class="dk-plain" aria-label="关闭面板">✕</button></div>
        <div role="status" class="dk-status">正在读取弹幕…</div>
        <div class="dk-tabs" role="tablist" aria-label="弹幕设置">
          <button role="tab" data-tab="source" aria-selected="true">来源</button>
          <button role="tab" data-tab="style">样式</button>
          <button role="tab" data-tab="display">显示</button>
          <button role="tab" data-tab="filter">过滤</button>
        </div>
        <div class="dk-body">
        <section role="tabpanel" data-page="source">
          <div data-a="item" class="dk-item"></div>
          <select data-a="sources" aria-label="播放来源"></select>
          <div class="dk-shift">
            <button data-a="earlier" aria-label="提前 0.5 秒">−0.5</button>
            <label><input type="number" inputmode="decimal" data-a="shift" min="-600" max="600" step="0.1" aria-label="本次延时秒数"> 秒</label>
            <button data-a="later" aria-label="推迟 0.5 秒">+0.5</button>
            <button data-a="zero">归零</button>
          </div>
          <small>本次偏移 <output data-a="offset"></output>，正数推迟。</small>
          <div data-a="searchbox" class="dk-group" hidden>
            <div class="dk-flex"><strong>在线搜索</strong><small>默认仅本次播放</small></div>
            <select aria-label="搜索服务" data-a="providers"></select>
            <div class="dk-pair"><button data-a="auto" class="dk-strong">自动匹配本集</button>
              <button data-a="manual" aria-expanded="false">手动搜索</button></div>
            <div data-a="custom" hidden>
              <div class="dk-inputrow"><input type="search" data-a="keyword" maxlength="120" aria-label="动漫名称或别名" placeholder="输入动漫名称或别名" autocomplete="off"><button data-a="search">搜索</button></div>
            </div>
            <div class="dk-hint" data-a="searchNote" role="status"></div>
            <div data-a="matches" hidden>
              <label class="dk-stack">选择作品<select aria-label="作品" data-a="groups"></select></label>
              <label class="dk-stack">选择集数<select aria-label="分集" data-a="choices"></select></label>
              <button class="dk-strong" data-a="apply" disabled>使用所选弹幕</button>
              <button data-a="reuse" hidden>本季沿用此来源</button>
            </div>
            <details data-a="biliBox" class="dk-group">
              <summary>用 B 站链接加载</summary>
              <input type="text" data-a="biliInput" maxlength="1024" aria-label="B 站播放链接" placeholder="BV 号、ep 号或播放链接" autocomplete="off">
              <div class="dk-flex"><button data-a="biliLoad">所选服务加载</button><button data-a="direct">B 站直读</button></div>
              <small data-a="biliHelp"></small>
              <div class="dk-hint" data-a="biliNote" role="status"></div>
            </details>
          </div>
          <div class="dk-group" data-a="admin" hidden><a target="_blank" rel="noopener noreferrer">管理弹幕来源 ↗</a></div>
        </section>
        <section role="tabpanel" data-page="style" hidden>
          <label class="dk-stack">字体<input data-f="typeface" type="text" maxlength="80" placeholder="系统默认，或输入本机字体名称" autocomplete="off"></label>
          <div data-sliders="style"></div>
          <div class="dk-pair">
            <label class="dk-stack">边缘<select data-f="outline"><option value="0">无</option><option value="1">阴影</option><option value="2">描边</option></select></label>
            <label class="dk-stack">简繁转换<select data-f="script"><option value="original">原文</option><option value="simplified">简体</option><option value="traditional">繁体</option></select></label>
          </div>
          <div class="dk-pair"><label><input data-f="italic" type="checkbox">斜体</label>
            <label><input data-f="monochrome" type="checkbox">统一白字</label></div>
          <div class="dk-preview" data-a="sample"></div>
          <small>字体使用播放设备已安装的字库，简繁转换在本机完成。</small>
        </section>
        <section role="tabpanel" data-page="display" hidden>
          <div data-sliders="display"></div>
          <small>横穿用时越短，弹幕移动越快。</small>
          <div class="dk-pair"><label><input data-f="avoidOverlap" type="checkbox">防重叠</label>
            <label><input data-f="deduplicate" type="checkbox">同秒去重</label></div>
          <div class="dk-group"><strong>显示类型</strong></div>
          <div class="dk-pair">
            <label><input data-f="showScroll" type="checkbox">滚动</label><label><input data-f="showReverse" type="checkbox">逆向</label>
            <label><input data-f="showTop" type="checkbox">顶部</label><label><input data-f="showBottom" type="checkbox">底部</label>
          </div>
          <details class="dk-group" data-a="debug"><summary>播放诊断</summary><div class="dk-hint" data-a="stats"></div></details>
        </section>
        <section role="tabpanel" data-page="filter" hidden>
          <strong>屏蔽来源</strong>
          <div data-a="origins" class="dk-pair"></div>
          <small>按弹幕自带的标记分类。缺少标记或本地 XML 归入其他。</small>
          <label class="dk-stack dk-group">屏蔽词<textarea maxlength="1000" data-f="blocked" rows="5" placeholder="每行一个词"></textarea></label>
          <small>同时检查原文和转换后的文字。</small>
        </section>
        </div>
        <small data-a="notice" role="status"></small>
        <div class="dk-flex dk-group dk-bottom">
          <button data-a="reset" class="dk-plain">恢复默认</button>
          <button data-a="undo" hidden>撤销</button>
          <button data-a="retry">重载</button>
          <button class="dk-strong" data-a="save">保存偏好</button>
        </div>`;
        for (const [key,label,min,max,step,unit,tab] of sliders) {
            const field=document.createElement('label');
            field.className='dk-slider';
            field.textContent=label;
            const control=document.createElement('input');
            Object.assign(control,{type:'range',min,max,step});
            control.dataset.f=key;
            field.append(control,document.createElement('output'));
            $(el,'[data-sliders="'+tab+'"]').append(field);
        }
        for (const [bit,name] of [[1,'B 站'],[2,'巴哈'],[4,'弹弹'],[8,'其他']]) {
            const label=document.createElement('label'), box=document.createElement('input');
            box.type='checkbox';
            box.dataset.origin=bit;
            label.append(box,name,document.createElement('small'));
            $(el,'[data-a=origins]').append(label);
        }
        for (const button of el.querySelectorAll('button')) button.type='button';
        const tabs=[...el.querySelectorAll('[data-tab]')];
        function activate(current) {
            for (const tab of tabs) {
                const on=current===tab;
                tab.tabIndex=on ? 0 : -1;
                tab.setAttribute('aria-selected',String(on));
                $(el,'[data-page="'+tab.dataset.tab+'"]').hidden=!on;
            }
            $(el,'.dk-body').scrollTop=0;
        }
        tabs.forEach((tab,index)=>{
            tab.onclick=()=>activate(tab);
            tab.onkeydown=e=>{
                if (!['ArrowRight','ArrowLeft','Home','End'].includes(e.key)) return;
                e.preventDefault();
                const next=e.key==='Home'?0:e.key==='End'?tabs.length-1:(index+(e.key==='ArrowRight'?1:-1)+tabs.length)%tabs.length;
                tabs[next].click(); tabs[next].focus();
            };
        });
        activate(tabs[0]);
        return el;
    };
    class Session {
        constructor(deps,player,state) {
            this.deps=deps;
            this.player=player;
            this.item=state.NowPlayingItem;
            this.id=idOf(this.item.Id);
            this.media=state.MediaSource?.Id || state.PlayState?.MediaSourceId;
            this.key=state.PlaySessionId || state.PlayState?.PlaySessionId || '';
            this.api=deps.ServerConnections.getApiClient(this.item.ServerId) || deps.ServerConnections.currentApiClient();
            this.abort=new AbortController();
            this.shift=0;
            this.source='index=0';
            this.seq=0;
            this.wake=()=>this.attach();
        }
        async init() {
            this.me=await call(this.api,'Me',this.abort.signal);
            if (!this.me.allowed || this.gone) return;
            this.preferences=normalizePrefs(this.me.preferences);
            this.saved={...this.preferences};
            this.converter=text=>text;
            const d=await call(this.api,'Items/'+this.id+'/Sources',this.abort.signal);
            if (this.gone) return;
            this.button=document.createElement('button');
            this.button.type='button';
            this.button.className='jfdk-btn autoSize';
            this.button.title='在线弹幕 · 单击设置，右键开关';
            this.button.setAttribute('aria-label','在线弹幕');
            this.button.innerHTML='<span aria-hidden="true">弹</span>';
            this.panel=createPanel();
            this.button.onclick=e=>{ e.stopPropagation(); this.toggle(); };
            this.button.oncontextmenu=e=>{ e.preventDefault(); e.stopPropagation();
                this.preferences.enabled=!this.preferences.enabled;this.sync();this.visibility();
                this.a('notice').textContent='当前预览 · 保存后跟随账号'; };
            this.panel.addEventListener('click',e=>e.stopPropagation());
            this.panel.addEventListener('wheel',e=>e.stopPropagation(),{passive:true});
            this.panel.addEventListener('dblclick',e=>e.stopPropagation());
            this.panel.addEventListener('keyup',e=>e.stopPropagation());
            this.panel.addEventListener('keydown',e=>{
                e.stopPropagation();
                if (e.key==='Escape') { this.toggle(false); this.button.focus(); }
            });
            this.closeOutside=e=>{
                if (!this.panel.hidden && !this.panel.contains(e.target) && !this.button.contains(e.target)) this.toggle(false);
            };
            document.addEventListener('pointerdown',this.closeOutside,true);
            this.ui(d);
            this.conversion();
            this.watch=new MutationObserver(() => {
                if (!this.button.isConnected || !this.renderer?.video.isConnected || !this.panel.isConnected ||
                    !this.renderer?.layer.isConnected) this.attach();
            });
            this.watch.observe(document.body,{childList:true,subtree:true});
            document.addEventListener('fullscreenchange',this.wake);
            this.attach();
            if (this.preferences.enabled) await this.load();
            else this.status('已关闭弹幕');
        }
        a(k) { return $(this.panel,'[data-a="'+k+'"]'); }
        status(value) { if (!this.gone) $(this.panel,'.dk-status').textContent=value; }
        error(err) {
            if (!this.gone && this.panel && err.name!=='AbortError') this.status(errors[err.message] || '弹幕服务暂时不可用');
        }
        attach() {
            if (this.gone) return;
            const video=document.querySelector('.videoPlayerContainer video.htmlvideoplayer');
            if (video && (video!==this.renderer?.video || !this.renderer?.layer.isConnected)) {
                this.renderer?.destroy();
                this.renderer=new Renderer(video,()=>Number(this.player._currentPlayOptions?.transcodingOffsetTicks || 0)/1e7,this.preferences);
                this.draw();
            }
            const host=document.fullscreenElement && document.fullscreenElement.tagName!=='VIDEO' ?
                document.fullscreenElement : document.body;
            if (host!==this.panel.parentElement) host.append(this.panel);
            const controls=[...document.querySelectorAll('.btnVideoOsdSettings')];
            const before=controls.find(x=>x.getClientRects().length) || controls.at(-1);
            if (before && before.parentElement!==this.button.parentElement) before.before(this.button);
        }
        toggle(force) {
            const open=force ?? this.panel.hidden;
            this.panel.hidden=!open;
            this.button.setAttribute('aria-expanded',String(open));
            this.diagnostics();
        }
        diagnostics() {
            clearInterval(this.meter);
            if (this.gone || this.panel.hidden || !this.a('debug').open || $(this.panel,'[data-page=display]').hidden) return;
            let last=this.renderer?.frameCount || 0, at=performance.now();
            const measure=()=>{
                const r=this.renderer;
                if (!r) return;
                const now=performance.now(), delta=now-at;
                const rate=delta>250 ? Math.round((r.frameCount-last)*1000/delta)+' 帧/秒' : '采样中';
                const parts=[r.video.paused ? '暂停' : rate,'在屏 '+r.active.length+' 条',r.capacity+' 条轨道',
                    '原始 '+(this.data?.stats?.received ?? this.data?.lines?.length ?? 0)+' 条',
                    '倍速 '+r.video.playbackRate+'×','总偏移 '+r.offset.toFixed(2)+' 秒'];
                this.a('stats').textContent=parts.join(' · ');
                last=r.frameCount;at=now;
            };
            measure();
            this.meter=setInterval(measure,1000);
        }
        preview() {
            const p=this.preferences, sample=this.a('sample');
            sample.textContent=this.converter('弹幕预览 · 歡迎觀看');
            const family=p.typeface?.trim();
            Object.assign(sample.style,{
                fontFamily:family && /^[\p{L}\p{Nd} _-]{1,80}$/u.test(family) ? '"'+family+'",sans-serif' : 'inherit',
                fontSize:Math.min(32,p.fontSize)+'px',fontWeight:String(p.weight),fontStyle:p.italic?'italic':'normal',
                color:p.monochrome?'white':'#8ce7d9',opacity:String(p.opacity/100),
                textShadow:['none','0 2px 2px black','-1px -1px black,1px 1px black,-1px 1px black,1px -1px black'][p.outline]
            });
        }
        async conversion() {
            const script=this.preferences.script;
            if (script==='original') this.converter=text=>text;
            else {
                if (!dictionaries.has(script)) {
                    try {
                        const data=await call(this.api,'Chinese/'+script,this.abort.signal);
                        if (this.gone || script!==this.preferences.script) return;
                        dictionaries.set(script,buildConverter(data));
                    } catch {
                        if (this.gone || script!==this.preferences.script) return;
                        this.converter=text=>text;
                        this.a('notice').textContent='转换词典暂时不可用，显示原文';
                    }
                }
                if (dictionaries.has(script)) this.converter=dictionaries.get(script);
            }
            this.preview();this.draw();
        }
        sync() {
            this.button.dataset.on=String(this.preferences.enabled);
            for (const field of this.panel.querySelectorAll('[data-f]')) {
                const key=field.dataset.f;
                if (field.type==='checkbox') field.checked=this.preferences[key];
                else if (field.value!==String(this.preferences[key])) field.value=this.preferences[key];
                if (field.type==='range') {
                    const info=sliders.find(row=>row[0]===key);
                    field.nextElementSibling.textContent=this.preferences[key]+info[5];
                }
            }
            for (const box of this.panel.querySelectorAll('[data-origin]')) {
                const bit=Number(box.dataset.origin);
                box.checked=!!(this.preferences.blockOrigins & bit);
                box.nextElementSibling.textContent=this.origins ? (this.origins.get(bit)||0).toLocaleString() : '';
            }
            this.a('offset').textContent=this.shift.toFixed(1)+' 秒';
            this.a('shift').value=String(this.shift);
            this.a('undo').hidden=JSON.stringify(this.preferences)===JSON.stringify(this.saved);
            this.preview();
        }
        draw() {
            if (!this.renderer) return;
            this.renderer.rows=this.data?.lines || [];
            this.renderer.convert=this.converter;
            this.renderer.offset=(this.data?.offsetMs||0)/1000+this.shift;
            this.renderer.reset();
        }
        visibility() {
            // A temporary selection may outlive its server ticket. Hiding the
            // overlay must not discard it or repeat an upstream request.
            if (this.preferences.enabled && this.data?.lines.length) {
                this.draw();
                this.status(this.loadedStatus);
                return;
            }
            return this.load();
        }
        async load(next=this.source, title=this.currentTitle) {
            this.pending?.abort();
            this.pending=new AbortController();
            const seq=++this.seq;
            if (!this.preferences.enabled) {
                this.draw();this.status('已关闭弹幕');return false;
            }
            this.lastError='';
            const previous=this.data;
            this.status('正在读取弹幕…');
            const query=next+(this.media?'&mediaSourceId='+encodeURIComponent(this.media):'');
            try {
                const data=await call(this.api,'Items/'+this.id+'/Comments?'+query,this.pending.signal);
                if (this.gone || seq!==this.seq) return false;
                if (!data.lines.length && (next.startsWith('ticket=') || next==='local=true' && previous?.lines.length))
                    throw Error(data.status);
                this.source=next;
                this.currentTitle=title;
                this.data=data;
                this.origins=new Map();
                for (const line of data.lines) {
                    const key=line.origin || 8;
                    this.origins.set(key,(this.origins.get(key)||0)+1);
                }
                const tag={calibrated:' · 已校准',manual:' · 手动',hold:' · 待复核',matched:' · 自动匹配','season-matched':' · 本季规则',temporary:' · 临时'}[data.status] || '';
                const omitted=(data.stats?.received || data.lines.length)-data.lines.length;
                const extra=omitted>0 ? ' · 略过 '+omitted+' 条' : '';
                this.loadedStatus=data.lines.length ? data.provider+' · '+data.lines.length.toLocaleString()+' 条'+tag+extra :
                    errors[data.status] || '暂无弹幕';
                this.status(this.loadedStatus);
                this.sync();
                this.draw();
                return !!data.lines.length;
            } catch (err) {
                if (seq===this.seq && !this.gone && err.name!=='AbortError') {
                    this.lastError=errors[err.message] || '弹幕服务暂时不可用';
                    this.status(this.lastError+(this.data?.lines.length?' · 保留当前弹幕':''));
                }
                return false;
            } finally {
                if (seq===this.seq && !this.gone) {
                    const list=this.a('sources');
                    list.querySelector('[data-temporary]')?.remove();
                    if (this.source.startsWith('ticket=')) {
                        const entry=new Option('临时 · '+this.currentTitle,this.source);
                        entry.dataset.temporary='true';list.add(entry);
                    }
                    list.value=this.source;
                }
            }
        }
        search(details) {
            const a=k=>this.a(k);
            const providers=a('providers'), choices=a('choices'), groups=a('groups'), keyword=a('keyword');
            a('searchbox').hidden=false;
            this.me.providers.forEach(p=>providers.add(new Option(p.name,p.id)));
            const preferred=this.me.providers.some(p=>p.id===details.seasonProvider) ? details.seasonProvider : this.me.primary;
            if (this.me.providers.some(p=>p.id===preferred)) providers.value=preferred;
            keyword.value=details.name.slice(0,120);
            let controller, sequence=0, found=[], waitUntil=0, loading=false;
            const note=(message,bad=false)=>{
                a('searchNote').textContent=message;
                a('searchNote').dataset.error=String(bad);
            };
            const reset=()=>{
                sequence++;
                controller?.abort();
                if (loading) {
                    this.pending?.abort();
                    loading=false;
                    this.status(this.data?.lines.length?'保留当前弹幕':'已取消切换');
                }
                found=[];
                a('reuse').hidden=true;
                const viaProvider=!!this.me.linkProviders?.includes(providers.value);
                a('biliLoad').hidden=!viaProvider;
                a('biliHelp').textContent=(viaProvider?'所选服务可试读 ep 或 BV。':'')+
                    '直读由服务器访问 B 站，仅支持 BV 投稿。多分 P 需指定 ?p=序号。';
                a('biliNote').textContent='';
                choices.replaceChildren();groups.replaceChildren();
                a('matches').hidden=true;
                a('apply').disabled=true;
                a('auto').disabled=a('search').disabled=false;
                note('自动匹配会按当前季集查找，也可以输入其他片名。');
            };
            this.cancelSearch=reset;
            providers.onchange=()=>{reset();a('biliInput').value='';a('biliBox').open=false;};
            keyword.oninput=reset;
            const manual=show=>{
                a('custom').hidden=!show;
                a('manual').setAttribute('aria-expanded',String(show));
                a('manual').textContent=show?'收起输入':'手动搜索';
                if (show) { keyword.focus();keyword.select(); }
            };
            a('manual').onclick=()=>manual(a('custom').hidden);
            // Only offer a shared rule after the administrator has actually played the choice.
            const showReuse=()=>{
                const match=found.find(c=>c.ticket===choices.value);
                a('reuse').hidden=!(this.me.admin && match?.canReuse && this.source==='ticket='+match.ticket);
            };
            a('reuse').onclick=async()=>{
                const c=found.find(x=>x.ticket===choices.value);
                if (!c?.canReuse || !this.me.admin || this.source!=='ticket='+c.ticket || this.gone) return;
                const provider=providers.selectedOptions[0]?.text || '';
                if (!window.confirm('本季未指定来源的普通剧集都用「'+provider+'」的「'+c.name+'」'+(c.track?'（'+c.track+'）':'')+'？\n对所有可播放账号生效。手动指定、已校准和暂停的分集保持原样。')) return;
                const seq=sequence;
                a('reuse').disabled=true;
                note('正在核对本季集序…');
                try {
                    const saved=await call(this.api,'Admin/Items/'+this.id+'/SeasonChoice',controller.signal,'PUT',{ticket:c.ticket});
                    if (this.gone || seq!==sequence) return;
                    if (saved.ticket && this.source==='ticket='+c.ticket) {
                        this.source='ticket='+saved.ticket;
                        const entry=a('sources').querySelector('[data-temporary]');
                        if (entry) entry.value=this.source;
                    }
                    a('matches').hidden=true;
                    found=[];
                    note('已记住本季来源 · '+provider+' · '+c.name+'。已有分集设置保持不变。');
                } catch(err) {
                    if (!this.gone && seq===sequence && err.name!=='AbortError')
                        note(errors[err.message] || '未能保存本季来源，请重新搜索。',true);
                } finally {a('reuse').disabled=false;}
            };
            const selectGroup=()=>{
                choices.replaceChildren(new Option('请选择分集',''));
                const entries=found.filter(c=>String(c.row)===groups.value);
                const expected=entries.filter(c=>c.index===details.episode && c.index>0);
                for (const c of entries) {
                    const prefix=c.recommended?'推荐 · ':'';
                    choices.add(new Option(prefix+(c.episode || '分集 '+(c.index ?? '未编号')),c.ticket));
                }
                if (expected.length===1 && details.season>0) choices.value=expected[0].ticket;
                choices.disabled=!entries.length;
                a('apply').disabled=!choices.value;
                showReuse();
            };
            groups.onchange=selectGroup;
            choices.onchange=()=>{a('apply').disabled=!choices.value;showReuse();};
            const use=async(seq,automatic)=>{
                const c=found.find(x=>x.ticket===choices.value);
                if (!c || seq!==sequence) return;
                if (!this.preferences.enabled) { note('请先打开弹幕再选择来源。',true); return; }
                a('apply').disabled=true;
                note('正在读取 '+c.episode+'…');
                loading=true;
                const loaded=await this.load('ticket='+c.ticket,c.name+' · '+c.episode);
                if (seq===sequence) loading=false;
                if (seq!==sequence || this.gone) return;
                a('apply').disabled=!choices.value;
                showReuse();
                note(loaded ? (automatic?'已自动匹配 · ':'本次播放 · ')+c.name+' · '+c.episode :
                    '未能切换，请重试或改选其他分集。',!loaded);
            };
            a('apply').onclick=()=>use(sequence,false);
            const search=async automatic=>{
                const input=automatic ? details.name : keyword.value.trim();
                if (!input || input.length>120) {note('请输入 1 到 120 个字符的片名。',true);return;}
                if (performance.now()<waitUntil) {
                    note('请在 '+Math.ceil((waitUntil-performance.now())/1000)+' 秒后重试。',true);return;
                }
                reset();
                const seq=sequence, selected=providers.value;
                controller=new AbortController();
                waitUntil=performance.now()+3000;
                a('auto').disabled=a('search').disabled=true;
                note('正在搜索 “'+input+'”…');
                try {
                    const result=await call(this.api,'Items/'+this.id+'/Search',controller.signal,'POST',
                        {providerId:selected,keyword:automatic?null:input});
                    if (this.gone || seq!==sequence) return;
                    found=result.items;
                    if (!found.length) {
                        note(result.notInLibrary ? '御坂找到 '+result.notInLibrary+' 项，均未确认入库。请在御坂收录后重搜，或改选其他服务。' :
                            '没有搜索结果，试试其他片名。',true);
                        manual(true);return;
                    }
                    const catalog=new Map();
                    for (const c of found) {
                        if (!catalog.has(c.row)) catalog.set(c.row,{name:c.name,count:0});
                        catalog.get(c.row).count++;
                    }
                    groups.add(new Option('请选择作品',''));
                    for (const [id,v] of catalog) groups.add(new Option(v.name+' · '+v.count+' 项',String(id)));
                    const best=found.find(c=>c.recommended);
                    groups.value=best?String(best.row):catalog.size===1 ? String(found[0].row) : '';
                    selectGroup();
                    a('matches').hidden=false;
                    note(catalog.size+' 部作品 · '+found.length+' 项'+(result.notInLibrary?' · 已略过 '+result.notInLibrary+' 项未入库结果':'')+(result.partial?' · 结果不完整，请缩小搜索范围':
                        best ? ' · 可手动改选' : ' · 请选择作品和集数'));
                    if (best) {
                        choices.value=best.ticket;
                        a('apply').disabled=false;
                        if (automatic) await use(seq,true);
                    }
                    if (seq===sequence && !this.panel.hidden)
                        a('matches').scrollIntoView({block:'nearest'});
                } catch (err) {
                    if (!this.gone && seq===sequence && err.name!=='AbortError')
                        note(errors[err.message] || '搜索失败，请重试。',true);
                } finally {
                    if (seq===sequence) a('auto').disabled=a('search').disabled=false;
                }
            };
            const loadBili=async direct=>{
                if (!this.preferences.enabled) {a('biliNote').textContent='请先开启弹幕。';return;}
                const video=a('biliInput').value.trim();
                if (!video) {a('biliNote').textContent=errors['invalid-video'];return;}
                reset();
                const seq=sequence;
                const out=a('biliNote');
                a('direct').disabled=a('biliLoad').disabled=true;
                controller=new AbortController();
                try {
                    out.textContent='正在读取 B 站弹幕…';
                    const data=await call(this.api,'Items/'+this.id+'/Bilibili',controller.signal,'POST',
                        {providerId:providers.value,video,direct});
                    if (seq!==sequence || this.gone) return;
                    waitUntil=performance.now()+3000;
                    loading=true;
                    const ok=await this.load('ticket='+data.ticket,'B 站 · '+data.name);
                    if (seq===sequence) {
                        loading=false;
                        out.textContent=ok?'已加载 '+data.name:this.lastError || '未能加载，请核对链接。';
                    }
                } catch(err) {
                    if (seq===sequence && !this.gone) out.textContent=errors[err.message] || '暂时无法加载';
                } finally {a('direct').disabled=a('biliLoad').disabled=false;}
            };
            a('biliLoad').onclick=()=>loadBili(false);
            a('direct').onclick=()=>loadBili(true);
            a('search').onclick=()=>search(false);
            a('auto').onclick=()=>search(true);
            keyword.onkeydown=e=>{
                if (e.key==='Enter' && !e.isComposing && !a('search').disabled) {e.preventDefault();search(false);}
            };
            reset();
        }
        ui(details) {
            const a=k=>this.a(k);
            const run=(k,fn)=>a(k).onclick=async e=>{
                e.stopPropagation();
                a(k).disabled=true;
                try { await fn(); }
                catch(err) { this.error(err); }
                finally { a(k).disabled=false; }
            };
            const sources=a('sources');
            if (this.me.admin) {
                const admin = a('admin');
                admin.hidden = false;
                const target = new URL('index.html',document.baseURI);
                target.hash = '/configurationpage?name=JfDanmaku&itemId='+this.id;
                admin.querySelector('a').href=target.href;
            }
            const available = details.state !== 'paused' && details.state !== 'media-changed';
            for (const entry of (available && details.sources) || []) {
                sources.add(new Option((entry.index===0?'首选':'备用 '+entry.index)+' · '+entry.name+(entry.title?' · '+entry.title:''),
                    'index='+entry.index));
            }
            if (!sources.length) sources.add(new Option(details.state==='paused'?'本集已暂停':'服务器默认','index=0'));
            if (this.me.canReadXml) sources.add(new Option('同名本地 XML','local=true'));
            const position=details.season!=null && details.episode!=null ?
                ' · S'+String(details.season).padStart(2,'0')+'E'+String(details.episode).padStart(2,'0') : '';
            a('item').textContent=details.name+position;
            sources.onchange=()=>{
                const value=sources.value;
                this.cancelSearch?.();
                if (!this.preferences.enabled) {
                    sources.value=this.source;
                    this.status('请先打开弹幕再切换来源');
                    return;
                }
                this.load(value,'');
            };
            if (this.me.canSearch && this.me.providers.length) this.search(details);
            run('close',()=>this.toggle(false));
            run('retry',()=>this.load());
            const shift=value=>{
                this.shift=Math.round(clamp(value,-600,600)*10)/10;
                this.sync();this.draw();
            };
            for (const name of ['earlier','later','zero'])
                run(name,()=>shift(name==='zero'?0:this.shift+(name==='later' ? .5 : -.5)));
            a('shift').onchange=()=>shift(Number(a('shift').value)||0);
            a('shift').onkeydown=e=>{if (e.key==='Enter') {e.preventDefault();a('shift').blur();}};
            a('debug').ontoggle=()=>this.diagnostics();
            for (const tab of this.panel.querySelectorAll('[data-tab]'))
                tab.addEventListener('click',()=>this.diagnostics());
            const preview=key=>{
                this.preferences.showFixed=this.preferences.showTop || this.preferences.showBottom;
                this.sync();
                a('notice').textContent=a('undo').hidden?'':'预览中 · 保存后跟随账号';
                if (key==='enabled') this.visibility();
                else if (key==='script') this.conversion();
                else if (key==='opacity' && this.renderer) this.renderer.layer.style.opacity=String(this.preferences.opacity/100);
                else this.draw();
            };
            for (const field of this.panel.querySelectorAll('[data-f]')) field.oninput=()=>{
                const k=field.dataset.f;
                this.preferences[k]=field.type==='checkbox'?field.checked:
                    field.type==='range'||k==='outline'?Number(field.value):field.value;
                preview(k);
            };
            for (const box of this.panel.querySelectorAll('[data-origin]')) box.oninput=()=>{
                const mask=Number(box.dataset.origin);
                this.preferences.blockOrigins=box.checked ? this.preferences.blockOrigins|mask : this.preferences.blockOrigins&~mask;
                preview('blockOrigins');
            };
            run('save',async()=>{
                if (!/^[\p{L}\p{Nd} _-]{0,80}$/u.test(this.preferences.typeface)) {
                    a('notice').textContent='字体名称仅支持文字、数字、空格、下划线和短横线。';return;
                }
                const saved=await call(this.api,'Me/Preferences',this.abort.signal,'PUT',this.preferences);
                this.saved=normalizePrefs(saved);
                this.sync();
                a('notice').textContent=a('undo').hidden?'已保存到你的 Jellyfin 账号':'保存成功，仍有未保存的修改';
            });
            const restore=async()=>{
                const changed=this.preferences.enabled!==this.saved.enabled;
                Object.assign(this.preferences,this.saved);
                this.sync();
                await this.conversion();
                if (changed) await this.visibility();
            };
            run('undo',async()=>{await restore();a('notice').textContent='已撤销未保存的偏好';});
            run('reset',async()=>{
                if (!window.confirm('清除你的弹幕偏好并恢复服务器默认值？分集绑定不受影响。')) return;
                this.saved=normalizePrefs(await call(this.api,'Me/Preferences',this.abort.signal,'DELETE'));
                await restore();
                a('notice').textContent='已恢复服务器默认值';
            });
            this.sync();
        }
        destroy() {
            this.gone=true;
            this.cancelSearch?.();
            clearInterval(this.meter);
            this.abort.abort();
            this.pending?.abort();
            this.watch?.disconnect();
            document.removeEventListener('fullscreenchange',this.wake);
            if (this.closeOutside) document.removeEventListener('pointerdown',this.closeOutside,true);
            this.button?.remove();
            this.panel?.remove();
            this.renderer?.destroy();
            this.data=null;
        }
    }

    class Overlay {
        constructor(deps) {
            if (window[instance]) return;
            try {
                const {events,playbackManager:pm,ServerConnections:connections}=deps;
                let session;
                const css=document.createElement('style');
                css.id='jfdk-style';
                css.textContent=style;
                document.head.append(css);
                const close=()=>{ try {session?.destroy();} catch { /* always release old state */ } session=null; };
                const begin=(_,player,state)=>{
                    try {
                        if (player?.id!=='htmlvideoplayer' || !state?.NowPlayingItem?.Id || !pm.isPlayingLocally(['Video'],player)) return;
                        close();
                        session=new Session(deps,player,state);
                        const active=session;
                        active.init().catch(e=>{ if (e.name!=='AbortError') active.error(e); });
                    } catch { close(); }
                };
                events.on(pm,'playbackstart',begin);
                events.on(pm,'playbackstop',(_,info)=>{
                    if (!session || info?.player!==session.player) return;
                    const stopped=info?.state?.NowPlayingItem?.Id;
                    if (stopped && idOf(stopped)!==session.id) return;
                    const key=info?.state?.PlaySessionId || info?.state?.PlayState?.PlaySessionId;
                    if (key && session.key && key!==session.key) return;
                    close();
                });
                events.on(connections,'localusersignedout',close);
                // Jellyfin also bubbles a synthetic pagehide on SPA route changes, including entering the player.
                window.addEventListener('pagehide',event=>{
                    if (event.isTrusted && !event.persisted) close();
                });
                window[instance]=true;
                // Registration can complete while an existing local video is already playing.
                const player=pm.getCurrentPlayer?.();
                if (player?.id==='htmlvideoplayer' && pm.isPlayingLocally(['Video'],player)) {
                    begin(null,player,pm.getPlayerState(player));
                }
            } catch { /* optional Web integration must not block Jellyfin */ }
        }
    }
    window[mount]=deps=>new Overlay(deps);
    // A page opened during an update can still reference the older single-file entry.
    if (typeof window.JfDanmakuFactoryV1 === 'undefined') {
        window.JfDanmakuFactoryV1=()=>class extends Overlay {
            constructor(deps) {
                super(deps);
                this.id='jf.danmaku.web.v1';
                this.name='Danmaku';
                this.type='danmaku-overlay';
            }
        };
    }
})();
