'use strict';
// The same connected-panel renderer powers the isolated preview. Sample
// edits stay in this closure and never call IPC or alter a game's settings.
window.mountOverlayLive = (root, { designOnly = false, translate = null, thumbnail = false } = {}) => {
  root._overlayDispose?.();
  const lifetime = new AbortController();
  const runtime = designOnly ? null : window.overlayRuntime;
  const text = value => translate ? translate(value) : value;
  // Translate static controls when built. Telemetry updates only dynamic fields.
  const translateOutput = () => {
    if (!translate) return;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode, raw = node.textContent, key = raw.trim();
      if (key) {
        const localized = translate(key);
        if (localized !== key) node.textContent = raw.replace(key, localized);
      }
    }
    for (const el of root.querySelectorAll('[title],[aria-label]')) for (const attr of ['title', 'aria-label']) {
      if (el.hasAttribute(attr)) {
        const raw = el.getAttribute(attr);
        const localized = translate(raw);
        const separator = raw.indexOf(' / ');
        el.setAttribute(attr, attr === 'title' && localized === raw && separator >= 0
          ? raw.slice(0, separator + 3) + translate(raw.slice(separator + 3)) : localized);
      }
    }
  };
  // Translate static controls when built; dynamic status and fold labels translate directly.
  const sample = { epoch:1, nrAvailable:true, nrEnabled:true, effects:true, badge:false, tools:[], nrTools:[
    ['Structure Intensity',0,1,0,2], ['Global Tone Intensity',0,1,0,2],
    ['Enable DLSS Neural Rendering',1,1,0,1], ['Automatic / Character Mask',1,1,0,1],
    ['Character/Skin Structure',0,1,-1,2], ['Overall Intensity',0,1,0,2],
    ['Local Tone Intensity',0,1,0,2], ['Diffuse White (nits)',0,203,80,500],
    ['Motion Scale X Multiplier',0,1,-2,2], ['Motion Scale Y Multiplier',0,1,-2,2],
    ['NR UI Correction',1,1,0,1], ['Enable Upscaling (WIP)',1,0,0,1],
    ['NR Preset',4,0,0,3,['Default','Preset #1','Preset #2','Preset #3']],
    ['NR Style',4,0,0,2,['Default','Natural','Cinematic']],
    ['Depth Convention',4,0,0,2,['Use game NGX flag','Force normal depth','Force inverted depth']]
  ].map(([name,kind,value,min,max,options],i)=>({id:101+i,name,kind,value,min,max,options,step:kind===0?.01:1,available:true,effect:'RenoDX 6.5.3'})) };
  let status = designOnly ? sample : null, epoch = 0, connectedOnce = false, autoEpoch = 0;
  let viewGeneration = 0;
  let activeTab = 'nr', advancedOpen = designOnly, collapsed = false, coreOnly = false;
  const ZH_TOOL_NAMES = {
    'Structure Intensity': '结构细节强度',
    'Global Tone Intensity': '全局色调强度',
    'Enable DLSS Neural Rendering': '开启 DLSS 5 神经渲染',
    'Automatic / Character Mask': '角色与皮肤自动遮罩',
    'Character/Skin Structure': '角色/皮肤结构强度',
    'Overall Intensity': '神经渲染总强度',
    'Local Tone Intensity': '局部对比度与色调',
    'Diffuse White (nits)': '漫反射参考白点 (尼特)',
    'Motion Scale X Multiplier': '运动矢量 X 轴缩放',
    'Motion Scale Y Multiplier': '运动矢量 Y 轴缩放',
    'NR UI Correction': 'HUD / UI 界面保护校正',
    'Enable Upscaling (WIP)': '启用超分辅助管线',
    'NR Preset': '神经渲染预设',
    'NR Style': '神经渲染风格',
    'Depth Convention': '深度缓冲方向约定',
    'ReShade shader effects': '启用 ReShade 着色器效果',
    'On-screen status card': '屏幕左上角状态角标'
  };
  Object.assign(ZH_TOOL_NAMES, {
    'Feeder enabled':'启用 Feeder', 'Feeder enabled (original panel)':'启用 Feeder（在原始面板中设置）', 'Enable Feeder':'启用 Feeder', 'Work resolution (%)':'工作分辨率（%）',
    'Work sharpness':'工作锐度', 'Motion scale X':'运动矢量 X 轴缩放', 'Motion scale Y':'运动矢量 Y 轴缩放',
    'HDR contract':'HDR 色彩约定', 'Depth convention (-1 auto, 0 normal, 1 inverted)':'深度方向约定',
    'Upscale (0 bilinear, 1 FSR1, 2 DLSS SR)':'工作分辨率上采样', 'HDR10 bridge (-1 auto, 0 off, 1 on)':'HDR10 桥接',
    'HDR paper white (nits)':'HDR 参考白点（尼特）', 'Output stabiliser hold':'输出稳定器保持强度', 'Stabiliser change tolerance':'稳定器变化容差'
  });
  const zhStatus = value => window.overlayZh?.text(value) || value;
  const zhName = (n) => ZH_TOOL_NAMES[n] || n;
  const compactStyles = state => {
    const options = state?.nrTools?.find(tool => tool.id === 114)?.options;
    return options?.length === 3 && options[0] === 'Default' && options[1] === 'Natural' && options[2] === 'Cinematic';
  };
  const zhChoice = value => ({Default:'默认',Natural:'自然',Cinematic:'电影感',Unavailable:'不可用',
    'Preset #1':'预设 1','Preset #2':'预设 2','Preset #3':'预设 3',
    'Use game NGX flag':'使用游戏 NGX 标志','Force normal depth':'强制常规深度','Force inverted depth':'强制反向深度'})[value] || value;
  // Only reasons worth reading. While the bridge works the badge in the
  // header already says CONNECTED, so the line below it stays out of sight.
  const nrNote = () => !status ? '等待连接游戏进程…'
    : !status.nrTools ? '当前连接未提供 RenoDX 参数。'
    : status.nrAvailable ? '' : zhStatus(status.nrReason) || '暂未连接到 RenoDX DLSS 5 神经渲染运行时。';
  const feedNote = () => status && status !== sample && !status.feedTools
    ? '当前连接未提供 Feeder 参数。' : zhStatus(status?.feedReason) || (status?.feedPresent ? '' : '此游戏尚未连接 Feeder。');
  const observer = new ResizeObserver(() => runtime?.resize(Math.ceil(root.getBoundingClientRect().height)));
  observer.observe(root);
  root._overlayDispose = () => { lifetime.abort(); observer.disconnect(); };
  const el = (tag, cls, text) => { const e = document.createElement(tag); e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const send = (id, kind, value) => {
    if (status === sample) { if(id===0)sample.effects=!!value;else if(id===50)sample.badge=!!value;const t=[...sample.nrTools,...(sample.feedTools||[])].find(t=>t.id===id);if(t&&value>=t.min&&value<=t.max)t.value=value;update();return; }
    if (status) runtime?.setControl({ session: status.session, epoch: status.epoch, id, kind, value });
  };
  const closeChoices = except => root.querySelectorAll('.ol-dropdown').forEach(d => { if(d!==except) {d.querySelector('.ol-dropdown-menu').hidden=true;d.querySelector('.ol-dropdown-trigger').setAttribute('aria-expanded','false');} });
  document.addEventListener('pointerdown',e=>closeChoices(e.target.closest('.ol-dropdown')), {signal:lifetime.signal});
  root.addEventListener('scroll',e=>{if(!e.target.classList?.contains('ol-dropdown-menu'))closeChoices();},{capture:true,signal:lifetime.signal});
  function choice(t) {
    const box=el('div','ol-dropdown'), trigger=el('button','ol-dropdown-trigger'), menu=el('div','ol-dropdown-menu');
    trigger.type='button';trigger.dataset.liveId=t.id;trigger.setAttribute('aria-haspopup','listbox');trigger.setAttribute('aria-expanded','false');trigger.setAttribute('aria-label',zhName(t.name));
    menu.hidden=true;menu.setAttribute('role','listbox');menu.setAttribute('aria-label',zhName(t.name));
    box.append(trigger,menu);
    const close=()=>{menu.hidden=true;trigger.setAttribute('aria-expanded','false');};
    trigger.updateChoice = tool => {
      const options=tool.options||t.options||[];
      trigger.textContent=text(zhChoice((tool.available && options[tool.value-tool.min]) || 'Unavailable'));
      if(JSON.stringify(options)!==menu.dataset.options) {
        menu.dataset.options=JSON.stringify(options);menu.replaceChildren(...options.map((label,i)=>{
          const option=el('button','ol-dropdown-option',text(zhChoice(label)));option.type='button';option.dataset.value=i+t.min;option.setAttribute('role','option');
          option.onclick=()=>{send(t.id,t.kind,i+t.min);close();trigger.focus({preventScroll:true});};return option;
        }));
      }
      for(const o of menu.children)o.setAttribute('aria-selected',String(Number(o.dataset.value)===tool.value));
      if(trigger.disabled)close();
    };
    const open=()=>{
      if(trigger.disabled)return;closeChoices(box);menu.hidden=false;trigger.setAttribute('aria-expanded','true');
      const r=trigger.getBoundingClientRect(), height=Math.min(200,menu.scrollHeight), below=innerHeight-r.bottom-8;
      menu.style.width=`${r.width}px`;menu.style.left=`${r.left}px`;
      const upward=below<height&&r.top>below;
      menu.style.maxHeight=`${Math.max(40,Math.min(200,upward?r.top-8:below))}px`;
      menu.style.top=`${upward?Math.max(8,r.top-Math.min(height,r.top-8)):r.bottom+4}px`;
      (menu.querySelector('[aria-selected=true]')||menu.firstElementChild)?.focus({preventScroll:true});
    };
    trigger.onclick=()=>menu.hidden?open():close();
    trigger.onkeydown=e=>{if(['ArrowDown','ArrowUp'].includes(e.key)){e.preventDefault();open();}};
    box.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.preventDefault();e.stopPropagation();close();trigger.focus();}
      if(e.key==='Tab')close();
      if(!menu.hidden&&menu.contains(e.target)&&['ArrowDown','ArrowUp','Home','End'].includes(e.key)){
        e.preventDefault();const options=[...menu.children],index=options.indexOf(document.activeElement);
        options[e.key==='Home'?0:e.key==='End'?options.length-1:Math.max(0,Math.min(options.length-1,index+(e.key==='ArrowDown'?1:-1)))].focus({preventScroll:true});
      }
    });
    return box;
  }
  function editable(range) {
    const generation = viewGeneration;
    const value = el('input', 'ol-number'); value.type = 'number'; value.dataset.liveId = range.dataset.liveId;
    value.setAttribute('aria-label', `${range.closest('label').querySelector('span').textContent}数值`);
    range.nextElementSibling.replaceWith(value);
    range.addEventListener('input', () => { value.value = range.value; });
    value.addEventListener('input', () => { value.dataset.editing = 'true'; });
    const commit = () => {
      delete value.dataset.editing;
      // Chromium can commit a focused number as its DOM is being replaced.
      // A new game or reloaded shader can reuse the old numeric control ID.
      if (generation !== viewGeneration || lifetime.signal.aborted) return;
      const t = status?.feedTools?.find(t => t.id === Number(value.dataset.liveId)) || status?.nrTools?.find(t => t.id === Number(value.dataset.liveId)) || status?.tools?.find(t => t.id === Number(value.dataset.liveId));
      if (t?.available && value.value !== '' && value.validity.valid) send(t.id, t.kind, Number(value.value));
      else if (t) value.value = t.value;
    };
    value.addEventListener('change', commit);
    value.addEventListener('blur', () => {
      // A cancelled edit may blur without a change event or another game snapshot.
      if (value.dataset.editing && generation === viewGeneration && !lifetime.signal.aborted) { delete value.dataset.editing; update(); }
    });
    value.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); value.blur(); } });
  }
  function addTool(target, t) {
    // Feeder's signed tri-state values use the same compact dropdown widget.
    const feedChoices={306:['自动','强制 SDR','强制 HDR'],307:['自动','正向深度','反向深度'],308:['双线性','FSR 1','DLSS SR（实验性）'],309:['自动','关闭','开启']};
    if(feedChoices[t.id])t={...t,options:feedChoices[t.id],name:{306:'HDR 色彩契约',307:'深度方向约定',308:'工作分辨率上采样',309:'HDR10 桥接'}[t.id]};
    const displayName = zhName(t.name);
    const isChoice=t.kind===4||!!t.options;
    const row = el(isChoice?'div':'label', isChoice?'ol-choice':t.kind===0?'ol-slider':'ol-check ol-live-toggle');
    row.title = `${t.effect || 'ReShade'} / ${displayName}`;
    if(isChoice){row.append(el('span','',displayName),choice(t));target.append(row);return;}
    const input = el('input', ''); input.dataset.liveId = t.id;
    if (t.kind === 0) {
      input.type = 'range'; input.min = t.min; input.max = t.max; input.step = t.step;
      row.append(el('span', '', displayName), input, el('output', '', ''));
      editable(input);
    } else { input.type = 'checkbox'; row.append(input, el('span', '', displayName)); }
    input.addEventListener('input', () => send(t.id, t.kind, [0, 4].includes(t.kind) ? Number(input.value) : Number(input.checked)));
    target.append(row);
  }
  function bindNr(panel) {
    for (const control of panel.querySelectorAll('input, button')) control.disabled = true;
    const masterNote = panel.querySelector('.ol-master small');
    if (masterNote) {
      masterNote.textContent = status===sample ? '' : status?.nrAvailable ? '已连接游戏'
        : status && !status.nrTools ? '不可用' : '等待 RenoDX 响应';
      masterNote.hidden = status===sample;
    }
    const badgeNote = panel.querySelector('.ol-badge small');
    if (badgeNote) {
      badgeNote.textContent = status===sample ? '' : '在游戏画面上显示 DLSS 5 开关状态';
      badgeNote.hidden = status===sample;
    }
    const headerBadge = panel.querySelector('.ol-prototype');
    if (headerBadge) {
      headerBadge.textContent = status===sample ? '' : status?.nrAvailable ? '已连接游戏' : '未连接';
      headerBadge.hidden = status===sample;
    }
    const mapping = [[panel.querySelector('#olStructure'), 101], [panel.querySelector('#olTone'), 102],
      [panel.querySelector('.ol-master input'), 103], [panel.querySelector('.ol-badge input'), 50],
      [panel.querySelector('.ol-muted input[type=checkbox]'), 104],
      [panel.querySelector('#olMaskStructure'), 105]];
    for (const [input, id] of mapping) {
      input.dataset.liveId = id;
      if (id === 50) input.dataset.statusCard = 'true';
      input.addEventListener('input', () => send(id, input.type === 'range' ? 0 : 1, input.type === 'range' ? Number(input.value) : Number(input.checked)));
      if (input.type === 'range') editable(input);
    }
    panel.querySelector('.ol-muted .ol-check small').textContent = 'RenoDX 角色/皮肤保护遮罩';
    const maskLabel = panel.querySelector('.ol-muted .ol-check');
    for (const node of maskLabel.childNodes) if (node.nodeType === Node.TEXT_NODE && node.textContent.includes('模型自动遮罩')) node.textContent = ' 角色自动遮罩 ';
    panel.querySelector('.ol-muted').classList.toggle('ol-muted', !status?.nrAvailable);
    panel.querySelector('#olMaskStructure').previousElementSibling.textContent = '角色/皮肤结构强度';
    const extra = panel.querySelector('.ol-group').parentElement;
    extra.replaceChildren(el('h4', '', '更多 DLSS 5 神经渲染高级控制'));
    const tools = el('div', 'ol-additional'); extra.append(tools);
    const compact = compactStyles(status);
    // Preserve consumers with other style lists through the full dropdown.
    for (const t of status?.nrTools || []) if (![101, 102, 103, 104, 105].includes(t.id) && (t.id !== 114 || !compact)) addTool(tools, t);
    if (!status?.nrTools) tools.append(el('p', 'ol-live-note', '重启游戏或按 Home 键打开完整中文高级菜单。'));
    const models = panel.querySelector('.ol-models');
    models.parentElement.hidden = !compact;
    models.parentElement.querySelector('h4').textContent = '神经渲染画质风格';
    for (const [i, model] of [...models.children].entries()) {
      model.textContent = `模式 ${['A', 'B', 'C'][i]} · ${['默认', '自然', '电影感'][i]}`;
      model.dataset.styleValue = i;
      model.onclick = () => send(114, 4, i);
      model.classList.remove('selected'); model.setAttribute('aria-pressed', 'false');
    }
    // The style buttons stay above the scrollable advanced controls.
    extra.before(models.parentElement);
    panel.querySelector('footer').textContent = status===sample?'当前为交互式设计预览。进入游戏后自动连接 RenoDX DLSS 5，按 Home 键可呼出完整中文调节面板。':status?.nrAvailable
      ? '实时 RenoDX DLSS 5 设置已连接。A/B/C 切换神经渲染风格；按 Home 键可呼出完整 ReShade + MFG + DLSS 5 全中文高级菜单。'
      : '正在等待游戏加载 RenoDX DLSS 5 模块… 按 Home 键可随时打开完整中文菜单。';
  }
  function build() {
    ++viewGeneration;
    window.mountOverlayPanel(root);
    const panel = root.querySelector('.ol-panel');
    panel.classList.add('ol-connected', 'ol-compact');
    if (thumbnail) panel.classList.add('ol-thumbnail');
    bindNr(panel);
    const header = panel.querySelector('header'), footer = panel.querySelector('footer');
    const panes = el('div','ol-panes'), nr = el('div','ol-pane');
    nr.dataset.overlayPane='nr';
    for(const node of [...panel.children])if(node!==header&&node!==footer)nr.append(node);
    const advanced=nr.querySelector('.ol-additional').parentElement;
    const details=el('details','ol-advanced');details.open=advancedOpen;
    details.append(el('summary','','高级参数'));
    advanced.querySelector('h4')?.remove();
    details.append(...advanced.childNodes);advanced.replaceWith(details);
    details.addEventListener('toggle',()=>{advancedOpen=details.open;closeChoices();});
    const feed=el('div','ol-pane');feed.dataset.overlayPane='feed';
    const feedSection=el('section','ol-feed-section');feedSection.append(el('h4','','Feeder 参数'));
    if (status?.feedPresent) for(const t of status.feedTools || []) addTool(feedSection,t);
    feedSection.append(el('p','ol-live-note ol-feed-status',feedNote()));
    feed.append(feedSection);
    const fx=el('div','ol-pane');fx.dataset.overlayPane='fx';
    const fxSection=el('section','ol-fx-section');fxSection.append(el('h4','','ReShade 着色器'));
    addTool(fxSection,{id:0,kind:3,name:'ReShade shader effects'});
    let previousEffect='';
    for(const t of status?.tools||[]){
      if(t.effect!==previousEffect){fxSection.append(el('h4','ol-live-effect',t.effect));previousEffect=t.effect;}
      addTool(fxSection,t);
    }
    if(!status?.tools?.length)fxSection.append(el('p','ol-live-note','未检测到额外的 .fx 着色器参数。'));
    fx.append(fxSection);
    const statePane=el('div','ol-pane');statePane.dataset.overlayPane='status';
    const stateSection=el('section','ol-status-detail');stateSection.append(el('h4','','运行状态'),el('dl','ol-status-list'));
    statePane.append(stateSection,el('p','ol-live-note','帧生成倍率与更多高级选项可按 Home 在原有菜单中查看。'));
    panes.append(nr,feed,fx,statePane);
    const tabs=el('nav','ol-tabs');tabs.setAttribute('role','tablist');tabs.setAttribute('aria-label','面板分页');
    const setTab=value=>{
      activeTab=value;closeChoices();
      for(const button of tabs.children){const selected=button.dataset.overlayTab===value;button.setAttribute('aria-selected',String(selected));button.tabIndex=selected?0:-1;}
      for(const pane of panes.children) pane.hidden=pane.dataset.overlayPane!==value;
      panes.scrollTop=0;
    };
    for(const [id,label] of [['nr','DLSS 5'],['feed','Feeder'],['fx','着色器'],['status','状态']]){
      const pane=panes.querySelector('[data-overlay-pane="'+id+'"]');
      pane.setAttribute('role','tabpanel');pane.setAttribute('aria-label',text(label));
      const button=el('button','ol-tab',label);button.type='button';button.dataset.overlayTab=id;button.setAttribute('role','tab');
      button.onclick=()=>setTab(id);tabs.append(button);
    }
    tabs.addEventListener('keydown',event=>{
      if(!['ArrowLeft','ArrowRight'].includes(event.key))return;
      event.preventDefault();const index=[...tabs.children].indexOf(document.activeElement);
      const next=tabs.children[(index+(event.key==='ArrowRight'?1:3))%4];next.click();next.focus();
    });
    const title=el('span','ol-compact-title','NeuralFrame 控制面板');
    const badge=el('span','ol-prototype');
    badge.hidden=designOnly;
    const fold=el('button','ol-fold');fold.type='button';
    const strip=el('div','ol-status-strip');strip.append(el('span','ol-connection'),el('span','ol-nr-summary'));
    const note=el('p','ol-live-note ol-nr-status',nrNote());
    const foldPanel=()=>{panes.hidden=footer.hidden=collapsed;strip.hidden=collapsed||designOnly;tabs.hidden=collapsed||coreOnly;note.hidden=collapsed||!note.textContent;fold.textContent=collapsed?'+':'−';fold.setAttribute('aria-label',text(collapsed?'展开面板':'收起面板'));fold.setAttribute('aria-expanded',String(!collapsed));closeChoices();};
    fold.onclick=()=>{collapsed=!collapsed;foldPanel();};
    header.replaceChildren(title,badge,fold);
    footer.className='ol-live-hotkey';
    footer.textContent=`${root.dataset.overlayHotkey||'F8'} 显示／隐藏 · 拖动标题栏移动 · 右下角缩放 · Home 高级菜单`;
    panel.replaceChildren(header,tabs,panes,strip,note,footer);
    setTab(activeTab);foldPanel();
    if(designOnly && !thumbnail){
      const toolbar=el('div','ol-preview-toolbar');
      const views=el('div','ol-preview-views');views.setAttribute('role','group');views.setAttribute('aria-label','预览范围');
      for(const [core,label] of [[false,'全部实时工具'],[true,'DLSS 5 核心控制']]){
        const button=el('button','',label);button.type='button';button.setAttribute('aria-pressed',String(coreOnly===core));
        button.onclick=()=>{coreOnly=core;setTab('nr');foldPanel();for(const [i,b] of [...views.children].entries())b.setAttribute('aria-pressed',String(coreOnly===Boolean(i)));};
        views.append(button);
      }
      const backends=el('div','ol-preview-backends');backends.setAttribute('role','group');backends.setAttribute('aria-label','演示宿主');
      const selectBackend=(useFeeder,button)=>{
        const restoreFocus=document.activeElement===button;
        if(Boolean(sample.feedPresent)===useFeeder)return;
        sample.feedPresent=useFeeder;
        if(!useFeeder){
          delete sample.feedReason;
        }else{
          sample.feedReason='Feeder 参数适用于无原生 DLSS 游戏。';
          sample.feedTools??=[['启用 Feeder 深度馈送',1,1,0,1],['工作分辨率 (%)',0,100,50,100],['工作锐度',0,.3,0,1],['运动矢量缩放 X',0,1,-2,2],['运动矢量缩放 Y',0,1,-2,2],['HDR 色彩契约',0,-1,-1,1],['深度方向约定',0,-1,-1,1],['工作分辨率上采样',0,0,0,2],['HDR10 桥接',0,-1,-1,1],['HDR 参考白点 (尼特)',0,203,50,1000],['输出稳定器保持',0,0,0,1],['稳定器变化容差',0,.04,0,1]].map(([name,kind,value,min,max],i)=>({id:301+i,name,kind,value,min,max,step:[0,1,5,6,7,8,9].includes(i)?1:.01,available:i!==0,effect:'Feeder 1.19.0'}));
        }
        redraw();
        if(restoreFocus)root.querySelector(`[data-preview-backend="${useFeeder?'feeder':'renodx'}"]`)?.focus({preventScroll:true});
      };
      for(const [useFeeder,id,label,cls] of [[false,'renodx','RenoDX',''],[true,'feeder','Feeder + RenoDX','ol-preview-backend']]){
        const button=el('button',cls,label);button.type='button';button.dataset.previewBackend=id;
        button.setAttribute('aria-pressed',String(Boolean(sample.feedPresent)===useFeeder));
        button.onclick=()=>selectBackend(useFeeder,button);
        backends.append(button);
      }
      toolbar.append(views,backends);
      panel.after(toolbar);
    }
  }
  function update() {
    const note = root.querySelector('.ol-nr-status'); if (note) { note.textContent = text(nrNote()); note.hidden = collapsed || !note.textContent; }
    const feederNote = root.querySelector('.ol-feed-status');
    feederNote.textContent = text(feedNote());
    feederNote.hidden = !feederNote.textContent;
    for (const input of root.querySelectorAll('[data-live-id]')) {
      const id = Number(input.dataset.liveId);
      const t = id >= 301 ? status?.feedPresent&&status.feedTools?.find(t=>t.id===id) : id === 0 ? { kind: 3, value: status?.effects ? 1 : 0, available: !!status } :
        // The on-screen status card is the add-on's own, so it is available
        // as soon as the overlay is connected - with or without a consumer.
        input.dataset.statusCard ? { kind: 1, value: status?.badge ? 1 : 0, available: typeof status?.badge === 'boolean', effect: 'NeuralFrame', name: 'On-screen status card' } :
        id >= 101 ? status?.nrAvailable && status.nrTools?.find(t => t.id === id) : status?.tools.find(t => t.id === id);
      input.disabled = !t?.available;
      if (!t) {if(input.type==='checkbox')input.checked=false;if(input.type==='number')input.value='';continue;}
      input.title = `${t.effect || 'ReShade'} / ${text(zhName(t.name || (id === 0 ? 'ReShade shader effects' : '')))}`;
      if (input.type === 'range' || input.type === 'number') {
        input.min = t.min; input.max = t.max; input.step = t.step;
        if (input.dataset.dragging || input.dataset.editing || input.previousElementSibling?.dataset.dragging) continue;
        const formatted = t.value.toFixed(2);
        input.value = input.type === 'number' && Number(formatted) === t.value ? formatted : String(t.value);
      }
      else if(input.updateChoice) input.updateChoice(t);
      else input.checked = !!t.value;
    }
    const style = status?.nrAvailable && status.nrTools?.find(t => t.id === 114);
    const correctStyles = compactStyles(status);
    for (const model of root.querySelectorAll('[data-style-value]')) {
      model.disabled = !style?.available || !correctStyles;
      const selected = !model.disabled && Number(model.dataset.styleValue) === style.value;
      model.classList.toggle('selected', selected); model.setAttribute('aria-pressed', String(selected));
    }
    const connection=status===sample?'':status?'已连接游戏':'等待游戏';
    const nrToggle=status?.nrAvailable&&status.nrTools?.find(t=>t.id===103&&t.available);
    const nrState=nrToggle?(nrToggle.value?'开启':'关闭'):'不可用';
    const badge=root.querySelector('.ol-prototype');
    if(badge){badge.hidden=status===sample;badge.textContent=status===sample?'':text(status?'实时':'等待连接');}
    const strip=root.querySelector('.ol-status-strip');
    if(strip){
      strip.hidden=collapsed||status===sample;
      strip.dataset.connected=String(!!status&&status!==sample);
      root.querySelector('.ol-connection').textContent=text(connection);
      root.querySelector('.ol-nr-summary').textContent=text(`神经渲染：${nrState}`);
    }
    const toolOption=id=>{const t=status?.nrAvailable&&status.nrTools?.find(t=>t.id===id&&t.available);return t?zhChoice(t.options?.[t.value-t.min]??String(t.value)):'不可用';};
    const feederState = !status?.feedPresent ? '未连接' : status.feedTools?.some(tool => tool.available) ? '已连接' : '不可用';
    const rows=[...(status===sample?[]:[['连接状态',connection]]),['神经渲染',nrState],['神经渲染预设',toolOption(113)],['神经渲染风格',toolOption(114)],['Feeder',feederState],['ReShade 效果',status?(status.effects?'开启':'关闭'):'不可用']];
    const list=root.querySelector('.ol-status-list');
    rows.forEach(([label,value], i) => {
      const display = text(value);
      const field = list.children[2*i+1];
      if (!field) list.append(el('dt','',text(label)),el('dd','',display));
      else if (field.textContent !== display) field.textContent = display;
    });
  }
  const redraw = () => { build(); translateOutput(); update(); };
  redraw();
  runtime?.onStatus(value => {
    if (!value && !connectedOnce) return;
    const newSession = status?.session !== value?.session;
    if (!value || newSession) autoEpoch = 0;
    const rebuild = !connectedOnce || newSession || epoch !== value?.epoch ||
      status?.nrAvailable !== value?.nrAvailable || status?.nrEnabled !== value?.nrEnabled ||
      compactStyles(status) !== compactStyles(value) ||
      status?.nrTools?.length !== value?.nrTools?.length || status?.tools?.length !== value?.tools?.length ||
      status?.feedPresent !== value?.feedPresent || status?.feedTools?.length !== value?.feedTools?.length;
    status = value; epoch = value?.epoch || 0;
    connectedOnce = true;
    if(value?.nrTools&&!value.nrEnabled&&autoEpoch!==epoch){autoEpoch=epoch;send(200,1,1);}
    if (rebuild) redraw(); else update();
  });
  return redraw;
};
