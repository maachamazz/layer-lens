(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

  /* ================= 設定 ================= */
  const DEFAULT_SETTINGS = { words: ['用紙', 'paper', 'temp', 'tmp'], dupGroups: false, dupHidden: true, outRatio: 50 };
  function loadSettings() {
    try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('ll-settings') || '{}') }; }
    catch (e) { return { ...DEFAULT_SETTINGS }; }
  }
  function saveSettings() {
    try { localStorage.setItem('ll-settings', JSON.stringify(state.settings)); } catch (e) { /* 保存できなくても動作は継続 */ }
  }

  /* ================= 状態 ================= */
  const state = {
    psd: null,
    fileName: '',
    fileSize: 0,
    nodes: [],          // 表示順（上から）のフラットリスト
    roots: [],          // ルートノード（上から）
    byId: new Map(),
    selected: null,     // 詳細を表示するレイヤー
    multi: new Set(),   // 複数選択（Ctrl/Shift+クリック）
    anchor: null,       // Shift 範囲選択の起点
    history: [],        // 「元に戻す」用の操作履歴
    future: [],         // 「やり直し」用
    filter: null,       // チェックキー
    search: '',
    collapsed: new Set(),
    pending: new Map(), // id -> 'apply' | 'delete'（マスク処理）
    renames: new Map(), // id -> 元の名前（変更済みのもの）
    visChanges: new Map(), // id -> 元の hidden（表示切り替え済みのもの）
    edits: 0,           // 複製・削除・貼り付け・消しゴムの件数
    clipboard: null,    // { layers, psd, text } レイヤーのコピー
    source: 'psd',      // 'psd' | 'clip'
    clipNotes: new Map(), // CLIP読み込み時: layer -> [{ key, msg }]
    thumbs: true,
    previewMode: 'all',
    composite: null,
    compositeIsFallback: false,
    settings: loadSettings(),
  };

  /* ================= チェック定義 ================= */
  const LEVELS = {
    err: { label: '要対応', cls: 'c-err' },
    warn: { label: '注意', cls: 'c-warn' },
    info: { label: '情報', cls: 'c-info' },
  };
  const CHECKS = [
    { key: 'compat', level: 'err', label: 'PSDで変わる要素（CLIP）', badge: 'CSP', cls: 'c-clip', clipOnly: true, tip: 'CLIP STUDIO独自の機能で、PSDに変換すると見た目や情報が変わる/失われるレイヤーです。' },
    { key: 'bounds', level: 'err', label: 'キャンバス外', badge: 'OUT', cls: 'c-out', tip: '描画範囲の大部分がキャンバスの外にあります。Cubismでは見切れる/位置がずれる原因になります。' },
    { key: 'mask', level: 'err', label: 'レイヤーマスク', badge: 'MASK', cls: 'c-mask', tip: 'Cubismへの読み込み時、レイヤーマスクは反映されません。マスクを適用（描画に焼き込み）するか削除してください。' },
    { key: 'clip', level: 'err', label: 'クリッピング', badge: 'CLIP', cls: 'c-clip', tip: 'PSDのクリッピングはCubismに引き継がれません。下のレイヤーと結合するか、Cubism側でクリッピングを再設定してください。' },
    { key: 'smart', level: 'err', label: 'スマートオブジェクト', badge: 'SO', cls: 'c-err', tip: 'スマートオブジェクトはラスタライズしてください。' },
    { key: 'text', level: 'err', label: 'テキストレイヤー', badge: 'TXT', cls: 'c-err', tip: 'テキストレイヤーはラスタライズしてください。' },
    { key: 'naming', level: 'warn', label: '命名規則違反', badge: 'NAME', cls: 'c-name', tip: 'デフォルト名・NGワード・前後の空白を含む名前です。Cubism上のパーツ名/アートメッシュ名になるので整理しておくと後が楽です。' },
    { key: 'dup', level: 'warn', label: '同名レイヤー', badge: 'DUP', cls: 'c-dup', tip: '同じ名前のレイヤーが複数あります。Cubism上で区別しづらく、IDの重複・取り違えの原因になります。' },
    { key: 'empty', level: 'warn', label: '空白レイヤー', badge: 'EMPTY', cls: 'c-empty', tip: '描画範囲が0pxのレイヤーです。不要なら削除してください。' },
    { key: 'blend', level: 'warn', label: '特殊なブレンドモード', badge: 'BLEND', cls: 'c-warn', tip: '通常・乗算・加算（覆い焼きリニア）以外のブレンドモードは、Cubismのバージョンによって再現されません。' },
    { key: 'fx', level: 'warn', label: 'レイヤー効果', badge: 'FX', cls: 'c-warn', tip: 'ドロップシャドウ等のレイヤー効果は読み込まれません。ラスタライズ（効果を統合）してください。' },
    { key: 'fill', level: 'warn', label: '「塗り」が100%未満', badge: 'FILL', cls: 'c-warn', tip: '「塗り」の不透明度はCubismに反映されません。「不透明度」で調整するか統合してください。' },
    { key: 'emptyGroup', level: 'info', label: '空のフォルダ', badge: 'EMPTY', cls: 'c-empty', tip: '中身のないフォルダです。' },
    { key: 'hidden', level: 'info', label: '非表示レイヤー', badge: null, cls: 'c-muted', tip: '非表示のレイヤー/フォルダです。差分として意図的なものか確認してください。' },
  ];
  const CHECK = Object.fromEntries(CHECKS.map(c => [c.key, c]));

  const BLEND_JA = {
    'pass through': '通過', normal: '通常', dissolve: 'ディザ合成', darken: '比較(暗)', multiply: '乗算',
    'color burn': '焼き込みカラー', 'linear burn': '焼き込み(リニア)', 'darker color': 'カラー比較(暗)',
    lighten: '比較(明)', screen: 'スクリーン', 'color dodge': '覆い焼きカラー', 'linear dodge': '覆い焼き(リニア)-加算',
    'lighter color': 'カラー比較(明)', overlay: 'オーバーレイ', 'soft light': 'ソフトライト', 'hard light': 'ハードライト',
    'vivid light': 'ビビッドライト', 'linear light': 'リニアライト', 'pin light': 'ピンライト', 'hard mix': 'ハードミックス',
    difference: '差の絶対値', exclusion: '除外', subtract: '減算', divide: '除算', hue: '色相', saturation: '彩度',
    color: 'カラー', luminosity: '輝度',
  };
  const SAFE_BLENDS = new Set(['normal', 'pass through', 'multiply', 'linear dodge']);
  const CANVAS_BLEND = {
    normal: 'source-over', multiply: 'multiply', screen: 'screen', overlay: 'overlay', darken: 'darken', lighten: 'lighten',
    'color dodge': 'color-dodge', 'color burn': 'color-burn', 'hard light': 'hard-light', 'soft light': 'soft-light',
    difference: 'difference', exclusion: 'exclusion', hue: 'hue', saturation: 'saturation', color: 'color',
    luminosity: 'luminosity', 'linear dodge': 'lighter',
  };
  const DEFAULT_NAME_RE = /^(レイヤー|layer|グループ|group|名称未設定|untitled|シェイプ|shape|長方形|楕円|多角形|rectangle|ellipse|polygon|line|ライン|新規レイヤー|new layer)[\s_-]*\d*$/i;
  const COPY_RE = /(のコピー|\bcopy\b|副本|拷贝)/i;

  /* ================= アイコン ================= */
  const ICON = {
    caret: '<path d="m6 9 6 6 6-6"/>',
    eyeOn: '<path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/>',
    eyeOff: '<path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M1 1l22 22"/>',
    folder: '<path d="M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z"/>',
    clip: '<path d="M6 4v8a4 4 0 0 0 4 4h9"/><path d="m15 12 4 4-4 4"/>',
  };
  function svg(path, cls = '') {
    const el = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    el.setAttribute('viewBox', '0 0 24 24');
    if (cls) el.setAttribute('class', cls);
    el.innerHTML = path;
    return el;
  }
  function h(tag, attrs = {}, ...children) {
    const el = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v == null || v === false) continue;
      if (k === 'class') el.className = v;
      else if (k === 'text') el.textContent = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : v);
    }
    for (const c of children.flat()) if (c != null) el.append(c);
    return el;
  }

  /* ================= UI 参照 ================= */
  const ui = {
    upload: $('#upload-view'), loading: $('#loading-view'), loadingText: $('#loading-text'), dash: $('#dash-view'),
    drop: $('#dropzone'), fileInput: $('#file-input'),
    tree: $('#tree'), checks: $('#checks'), detail: $('#detail'),
    preview: $('#preview'), overlay: $('#preview-overlay'), previewNote: $('#preview-note'),
    filterBar: $('#filter-bar'), filterLabel: $('#filter-label'), filterActions: $('#filter-actions'),
    exportBtn: $('#export-btn'), pendingCount: $('#pending-count'), search: $('#search'), toast: $('#toast'),
  };

  /* ================= テーマ ================= */
  $('#theme-btn').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', next);
    try { localStorage.setItem('ll-theme', next); } catch (e) { /* noop */ }
  });

  /* ================= トースト ================= */
  let toastTimer = 0;
  function toast(msg, type = 'ok') {
    ui.toast.textContent = msg;
    ui.toast.className = 'toast show' + (type === 'error' ? ' error' : '');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => ui.toast.classList.remove('show'), 3200);
  }

  /* ================= 読み込み ================= */
  function showView(name) {
    ui.upload.classList.toggle('hidden', name !== 'upload');
    ui.loading.classList.toggle('hidden', name !== 'loading');
    ui.dash.classList.toggle('hidden', name !== 'dash');
  }

  const liveCount = m => { let c = 0; for (const id of m.keys()) if (state.byId.has(id)) c++; return c; };
  const changeCount = () => liveCount(state.pending) + liveCount(state.renames) + liveCount(state.visChanges) + state.edits;
  const layersChanged = () => state.visChanges.size > 0 || state.edits > 0;

  function handleFile(file) {
    if (!file) return;
    if (!/\.(psd|clip)$/i.test(file.name)) { toast('.psd または .clip ファイルを選択してください', 'error'); return; }
    showView('loading');
    ui.loadingText.textContent = `「${file.name}」を読み込み中…`;
    file.arrayBuffer().then(buf => loadBuffer(buf, file.name, file.size)).catch(err => {
      console.error(err);
      showView(state.psd ? 'dash' : 'upload');
      toast('ファイルの読み込みに失敗しました', 'error');
    });
  }

  async function loadBuffer(buf, name, size, restore) {
    showView('loading');
    const isClip = /\.clip$/i.test(name) && !restore; // 復元データは常にPSD
    ui.loadingText.textContent = `「${name}」を解析中…`;
    // 描画を挟んでからパース（スピナーを表示させるため）
    await new Promise(resolve => setTimeout(resolve, 30));
    let psd, notes = new Map();
    try {
      if (isClip) {
        const res = await ClipReader.read(buf, (done, total) => { ui.loadingText.textContent = `CLIPファイルを変換中… ${done} / ${total}`; });
        psd = res.psd;
        notes = res.notes;
      } else {
        psd = agPsd.readPsd(buf, { useRawData: true, skipThumbnail: true, throwForMissingFeatures: false, logMissingFeatures: false });
      }
    } catch (err) {
      console.error(err);
      showView(state.psd ? 'dash' : 'upload');
      toast('解析に失敗しました：' + (err && err.message ? err.message : err)
        + (isClip ? '' : '（Photoshopで「互換性を優先」をオンにして保存し直すと読めることがあります）'), 'error');
      return;
    }
    state.psd = psd;
    state.source = restore ? restore.source : isClip ? 'clip' : 'psd';
    state.origKey = restore ? restore.key : `${name}|${size || buf.byteLength}`;
    state.autosaved = !!restore;
    hideRestoreBar();
    state.clipNotes = notes;
    state.fileName = name;
    state.fileSize = size || buf.byteLength;
    state.selected = null;
    state.multi.clear();
    state.anchor = null;
    state.history = [];
    state.future = [];
    state.filter = null;
    state.search = '';
    ui.search.value = '';
    state.collapsed.clear();
    state.pending.clear();
    state.renames.clear();
    state.visChanges.clear();
    state.edits = 0;
    idSeq = 0;
    resetPv();
    thumbCache.clear();
    if (restore) {
      const at = layersByPath();
      for (const [path, msgs] of restore.notes || []) { const l = at.get(path); if (l) state.clipNotes.set(l, msgs); }
      state.edits = Math.max(1, (restore.changes || 1) - (restore.pending || []).length);
    }
    buildModel();
    if (restore) {
      const at = layersByPath();
      for (const [path, op] of restore.pending || []) { const l = at.get(path); if (l) state.pending.set(idOf(l), op); }
    }
    showView('dash');
    renderAll();
    buildComposite();
    toast(restore ? `前回の作業を復元しました（変更 ${changeCount()} 件）` : `解析完了：${state.nodes.length} 項目`);
    if (!restore) checkAutosave();
  }
  // テスト・自動化用
  window.LayerLens = { loadBuffer, state };

  // インストール版（PWA）でエクスプローラーから PSD/CLIP を開いたとき
  if ('launchQueue' in window) {
    window.launchQueue.setConsumer(async params => {
      const handle = params.files && params.files[0];
      if (handle) handleFile(await handle.getFile());
    });
  }
  // オフライン対応（http/https で公開しているときだけ。file:// では使えない）
  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('sw.js').catch(e => console.warn('service worker', e));
  }

  ui.fileInput.addEventListener('change', e => { handleFile(e.target.files[0]); e.target.value = ''; });
  ui.drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); ui.fileInput.click(); } });
  ['dragenter', 'dragover'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); ui.drop.classList.add('drag'); }));
  ['dragleave', 'drop'].forEach(ev => document.addEventListener(ev, e => { e.preventDefault(); if (ev === 'drop' || !e.relatedTarget) ui.drop.classList.remove('drag'); }));
  document.addEventListener('drop', e => {
    const f = e.dataTransfer && e.dataTransfer.files[0];
    if (!f) return;
    if (changeCount() && !confirm('未保存の変更があります。破棄して別のファイルを開きますか？')) return;
    handleFile(f);
  });
  window.addEventListener('beforeunload', e => { if (changeCount()) { e.preventDefault(); e.returnValue = ''; } });

  $('#reset-btn').addEventListener('click', () => {
    if (changeCount() && !confirm('未保存の変更があります。破棄しますか？')) return;
    state.psd = null;
    state.pending.clear();
    state.renames.clear();
    state.visChanges.clear();
    state.edits = 0;
    compositeGen++;
    showView('upload');
  });

  /* ================= モデル構築 & チェック ================= */
  let idSeq = 0;
  function layerType(l) {
    if (l.children) return 'group';
    if (l.adjustment || l.vectorFill) return 'adjust';
    if (l.text) return 'text';
    if (l.placedLayer) return 'smart';
    return 'pixel';
  }

  // レイヤーオブジェクトごとに ID を固定（複製・削除で作り直しても選択や変更予定がずれない）
  let layerIds = new WeakMap();
  const idOf = layer => { let id = layerIds.get(layer); if (!id) { id = ++idSeq; layerIds.set(layer, id); } return id; };
  function buildModel() {
    state.nodes = [];
    state.byId.clear();
    const walk = (children, parent, depth) => {
      // ag-psd の children は下→上の順。クリッピングの基準を先に解決する
      const list = children.map(layer => ({
        id: idOf(layer), layer, parent, depth,
        name: layer.name || '',
        type: layerType(layer),
        isGroup: !!layer.children,
        issues: new Set(),
        clipBase: null, clipChildren: [],
        children: [],
      }));
      let base = null;
      for (const n of list) {
        if (n.layer.clipping && base) { n.clipBase = base; base.clipChildren.push(n); }
        else base = n;
      }
      const top = list.slice().reverse();
      for (const n of top) {
        state.byId.set(n.id, n);
        state.nodes.push(n);
        if (n.isGroup) n.children = walk(n.layer.children, n, depth + 1);
      }
      return top;
    };
    state.roots = walk(state.psd.children || [], null, 0);
    runChecks();
  }

  function hasEffects(l) {
    const fx = l.effects;
    if (!fx || fx.disabled) return false;
    return Object.entries(fx).some(([k, v]) => {
      if (k === 'scale' || k === 'disabled') return false;
      if (Array.isArray(v)) return v.some(e => e && e.enabled !== false);
      return v && typeof v === 'object' && v.enabled !== false;
    });
  }
  const hasMask = l => !!(l.mask || l.vectorMask);
  const layerW = l => Math.max(0, (l.right || 0) - (l.left || 0));
  const layerH = l => Math.max(0, (l.bottom || 0) - (l.top || 0));

  function namingProblem(name) {
    if (!name.trim()) return '名前が空です';
    if (name !== name.trim()) return '名前の前後に空白があります';
    if (DEFAULT_NAME_RE.test(name.trim())) return 'デフォルトのままの名前です';
    if (/^(レイヤー|layer)\s*\d+/i.test(name.trim())) return 'デフォルト名（レイヤー＋番号）が残っています';
    if (COPY_RE.test(name)) return '「コピー」を含む名前です';
    const lower = name.toLowerCase();
    const hit = state.settings.words.find(w => w && lower.includes(w.toLowerCase()));
    if (hit) return `NGワード「${hit}」を含みます`;
    return null;
  }

  function runChecks() {
    const { width: W, height: H } = state.psd;
    const s = state.settings;
    const dupMap = new Map();
    for (const n of state.nodes) {
      const l = n.layer;
      n.issues = new Set();
      n.notes = {};
      const nm = namingProblem(n.name);
      if (nm) { n.issues.add('naming'); n.notes.naming = nm; }
      if (l.hidden) n.issues.add('hidden');
      if (hasMask(l)) n.issues.add('mask');
      const cn = state.source === 'clip' && state.clipNotes.get(l);
      if (cn) { n.issues.add('compat'); n.notes.compat = cn.map(x => x.msg); }
      if (l.clipping && n.clipBase) n.issues.add('clip');
      if (hasEffects(l)) n.issues.add('fx');
      if (l.blendMode && !SAFE_BLENDS.has(l.blendMode)) n.issues.add('blend');
      if (l.fillOpacity != null && l.fillOpacity < 0.999) n.issues.add('fill');
      if (n.type === 'smart') n.issues.add('smart');
      if (n.type === 'text') n.issues.add('text');

      if (n.isGroup) {
        if (!l.children.length) n.issues.add('emptyGroup');
      } else if (n.type !== 'adjust') {
        const w = layerW(l), hgt = layerH(l);
        if (!w || !hgt) n.issues.add('empty');
        else {
          const iw = Math.min(W, l.right) - Math.max(0, l.left);
          const ih = Math.min(H, l.bottom) - Math.max(0, l.top);
          const inside = iw > 0 && ih > 0 ? iw * ih : 0;
          const outRatio = 1 - inside / (w * hgt);
          if (outRatio * 100 >= s.outRatio) { n.issues.add('bounds'); n.notes.bounds = `${Math.round(outRatio * 100)}% がキャンバス外`; }
        }
      }

      const key = n.name.trim();
      if (key && (s.dupGroups || !n.isGroup) && (s.dupHidden || !isEffectivelyHidden(n))) {
        if (!dupMap.has(key)) dupMap.set(key, []);
        dupMap.get(key).push(n);
      }
    }
    for (const [, arr] of dupMap) {
      if (arr.length < 2) continue;
      for (const n of arr) { n.issues.add('dup'); n.dupCount = arr.length; }
    }
  }
  function isEffectivelyHidden(n) {
    for (let p = n; p; p = p.parent) if (p.layer.hidden) return true;
    return false;
  }

  /* ================= 描画: 全体 ================= */
  function renderAll() {
    renderHeader();
    renderStats();
    renderChecks();
    renderTree();
    renderDiff();
    renderDetail();
    renderPending();
    renderNamer();
  }

  function renderHeader() {
    const psd = state.psd;
    $('#file-name').textContent = state.fileName;
    const tags = $('#file-tags');
    tags.innerHTML = '';
    const colorModes = { 0: 'Bitmap', 1: 'Grayscale', 2: 'Indexed', 3: 'RGB', 4: 'CMYK', 7: 'Multichannel', 8: 'Duotone', 9: 'Lab' };
    const mode = colorModes[psd.colorMode ?? 3] || '不明';
    const bits = psd.bitsPerChannel || 8;
    tags.append(
      h('span', { class: 'tag', text: `${psd.width} × ${psd.height} px` }),
      h('span', { class: 'tag', text: formatBytes(state.fileSize) }),
      h('span', { class: 'tag' + ((psd.colorMode ?? 3) !== 3 ? ' bad' : ''), text: mode, title: (psd.colorMode ?? 3) !== 3 ? 'Cubism用PSDはRGBカラーにしてください' : null }),
      h('span', { class: 'tag' + (bits !== 8 ? ' bad' : ''), text: `${bits}bit`, title: bits !== 8 ? 'Cubism用PSDは8bit/チャンネルにしてください' : null }),
    );
    if (Math.max(psd.width, psd.height) > 8192) tags.append(h('span', { class: 'tag', text: '大きめのキャンバス', title: '長辺8192pxを超えています。Cubismでの作業が重くなりやすいので、必要に応じて縮小を検討してください。' }));
  }

  function renderStats() {
    const layers = state.nodes.filter(n => !n.isGroup).length;
    const groups = state.nodes.length - layers;
    $('#st-layers').textContent = layers;
    $('#st-groups').textContent = groups;
    $('#st-total').textContent = state.nodes.length;
  }

  function countIssue(key) { return state.nodes.reduce((a, n) => a + (n.issues.has(key) ? 1 : 0), 0); }

  function renderChecks() {
    ui.checks.innerHTML = '';
    for (const lv of ['err', 'warn', 'info']) {
      ui.checks.append(h('div', { class: 'check-group' }, h('span', { class: 'chip ' + LEVELS[lv].cls, text: LEVELS[lv].label })));
      for (const c of CHECKS.filter(c => c.level === lv && (!c.clipOnly || state.source === 'clip'))) {
        const num = countIssue(c.key);
        const row = h('button', {
          class: `check-row ${c.cls}` + (num ? '' : ' zero') + (state.filter === c.key ? ' active' : ''),
          title: c.tip,
          onclick: () => setFilter(state.filter === c.key ? null : c.key),
        }, h('span', { class: 'dot' }), h('span', { class: 'label', text: c.label }), h('span', { class: 'num', text: num }));
        ui.checks.append(row);
        if (c.key === 'empty') {
          const total = num + countIssue('emptyGroup');
          if (total) ui.checks.append(h('button', { class: 'btn btn-sm btn-danger check-action', title: '描画範囲が0pxのレイヤーと、中身のないフォルダをまとめて削除します（Ctrl+Z で元に戻せます）',
            text: `空白レイヤー・空フォルダを一括削除（${total}）`, onclick: deleteEmptyLayers }));
        }
      }
    }
    // スコア（要対応 = 重み3, 注意 = 1）
    const errN = CHECKS.filter(c => c.level === 'err').reduce((a, c) => a + countIssue(c.key), 0);
    const warnN = CHECKS.filter(c => c.level === 'warn').reduce((a, c) => a + countIssue(c.key), 0);
    const total = Math.max(1, state.nodes.length);
    const flagged = state.nodes.filter(n => [...n.issues].some(k => CHECK[k].level !== 'info')).length;
    const score = Math.round(100 * (1 - flagged / total));
    $('#score-num').textContent = score;
    const fg = $('#ring-fg');
    fg.style.strokeDasharray = `${score} 100`;
    fg.style.stroke = errN ? (score < 60 ? 'var(--err)' : 'var(--warn)') : (warnN ? 'var(--warn)' : 'var(--ok)');
    $('#score-title').textContent = errN ? `要対応 ${errN} 件` : warnN ? '大きな問題はありません' : 'Cubismへの準備OK';
    renderFixBar();
    $('#score-sub').textContent = errN || warnN ? `注意 ${warnN} 件 ・ 問題のない項目 ${score}%` : 'すべてのチェックを通過しました';
  }

  /* ================= フィルタ ================= */
  function setFilter(key) {
    state.filter = key;
    if (key) switchTab('tree');
    renderChecks();
    renderTree();
    // 最初のヒットを選択
    if (key) {
      const first = state.nodes.find(n => n.issues.has(key));
      if (first) select(first.id, true);
    }
  }
  $('#filter-clear').addEventListener('click', () => { state.filter = null; state.search = ''; ui.search.value = ''; renderChecks(); renderTree(); });

  let searchTimer = 0;
  ui.search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { state.search = ui.search.value.trim().toLowerCase(); renderTree(); }, 120);
  });
  document.addEventListener('keydown', e => {
    if (ui.dash.classList.contains('hidden')) return;
    const typing = /INPUT|TEXTAREA/.test(document.activeElement.tagName);
    if (e.key === '/' && !typing) { e.preventDefault(); ui.search.focus(); }
    else if (e.key === 'Escape' && (state.filter || state.search)) { $('#filter-clear').click(); }
    else if (e.key === 'F2' && !typing && state.selected) { e.preventDefault(); startTreeRename(state.byId.get(state.selected)); }
    else if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); }
    else if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); }
    else if (!typing && (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a' && state.nodes.length) {
      // 表示中のレイヤーをすべて選択
      e.preventDefault();
      $$('.row', ui.tree).forEach(r => state.multi.add(+r.dataset.id));
      $$('.row', ui.tree).forEach(r => r.classList.add('sel'));
      renderNamer();
    }
    else if (!typing && (e.key === 'ArrowDown' || e.key === 'ArrowUp') && state.selected) {
      const rows = $$('.row', ui.tree);
      const i = rows.findIndex(r => +r.dataset.id === state.selected);
      const next = rows[i + (e.key === 'ArrowDown' ? 1 : -1)];
      if (next) { e.preventDefault(); select(+next.dataset.id, true); }
    }
  });

  function renderFilterBar() {
    const active = state.filter || state.search;
    ui.filterBar.classList.toggle('hidden', !active);
    if (!active) return;
    const parts = [];
    if (state.filter) parts.push(`${CHECK[state.filter].label}：${countIssue(state.filter)}件`);
    if (state.search) parts.push(`検索「${state.search}」`);
    ui.filterLabel.textContent = parts.join(' ／ ');
    ui.filterActions.innerHTML = '';
    if (state.filter === 'mask') {
      const targets = state.nodes.filter(n => n.issues.has('mask'));
      const applicable = targets.filter(canApplyMask);
      ui.filterActions.append(
        h('button', { class: 'btn btn-sm', text: `すべて適用 (${applicable.length})`, disabled: !applicable.length, title: 'マスクを描画に焼き込みます（フォルダ・無効マスクは削除扱い）',
          onclick: () => { targets.forEach(n => state.pending.set(n.id, canApplyMask(n) ? 'apply' : 'delete')); afterPendingChange(); } }),
        h('button', { class: 'btn btn-sm btn-danger', text: `すべて削除 (${targets.length})`,
          onclick: () => { targets.forEach(n => state.pending.set(n.id, 'delete')); afterPendingChange(); } }),
        h('button', { class: 'btn btn-sm btn-ghost', text: '取り消し', disabled: !targets.some(n => state.pending.has(n.id)),
          onclick: () => { targets.forEach(n => state.pending.delete(n.id)); afterPendingChange(); } }),
      );
    }
    if (state.filter === 'empty' || state.filter === 'emptyGroup') {
      ui.filterActions.append(h('button', { class: 'btn btn-sm btn-danger', text: 'まとめて削除', onclick: deleteEmptyLayers }));
    }
    if (state.filter === 'dup') {
      ui.filterActions.append(h('span', { class: 'muted small', text: '同じ名前ごとにまとめて表示しています' }));
    }
  }

  /* ================= ツリー ================= */
  function matchesFilter(n) {
    if (state.filter && !n.issues.has(state.filter)) return false;
    if (state.search && !n.name.toLowerCase().includes(state.search)) return false;
    return true;
  }

  function renderTree() {
    renderFilterBar();
    ui.tree.classList.toggle('no-thumb', !state.thumbs);
    ui.tree.innerHTML = '';
    thumbObserver.disconnect();
    const frag = document.createDocumentFragment();

    if (state.filter === 'dup') {
      // 同名はグループ化して表示
      const groups = new Map();
      for (const n of state.nodes) if (n.issues.has('dup') && matchesFilter(n)) {
        const k = n.name.trim();
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k).push(n);
      }
      for (const [name, arr] of groups) {
        frag.append(h('div', { class: 'check-group' }, h('span', { class: 'chip c-dup', text: `×${arr.length}` }), h('span', { text: name })));
        arr.forEach(n => frag.append(makeRow(n, false, true)));
      }
    } else if (state.filter || state.search) {
      // ヒットした項目 + 祖先（文脈表示）
      const show = new Set();
      for (const n of state.nodes) if (matchesFilter(n)) { show.add(n.id); for (let p = n.parent; p; p = p.parent) show.add(p.id); }
      for (const n of state.nodes) if (show.has(n.id)) frag.append(makeRow(n, !matchesFilter(n), false));
    } else {
      const walk = list => {
        for (const n of list) {
          frag.append(makeRow(n, false, false));
          if (n.isGroup && !state.collapsed.has(n.id)) walk(n.children);
        }
      };
      walk(state.roots);
    }
    if (!frag.childNodes.length) frag.append(h('div', { class: 'empty-state', text: state.nodes.length ? '該当するレイヤーはありません 🎉' : 'レイヤーがありません' }));
    ui.tree.append(frag);
    $('#toggle-all-btn').textContent = state.collapsed.size ? '全て開く' : '全て閉じる';
  }

  function makeRow(n, ctx, showPath) {
    const l = n.layer;
    const row = h('div', {
      class: ['row', n.isGroup && 'group', ctx && 'ctx', l.hidden && 'is-hidden', !l.hidden && n.parent && isEffectivelyHidden(n.parent) && 'in-hidden', n.clipBase && 'clipped', n.clipChildren.length && 'clip-base',
        hasMask(l) && 'has-mask', (state.pending.has(n.id) || state.renames.has(n.id) || state.visChanges.has(n.id)) && 'pending', (state.multi.has(n.id) || state.selected === n.id) && 'sel'].filter(Boolean).join(' '),
      role: 'treeitem', 'data-id': n.id, draggable: showPath ? null : 'true',
      style: `--d:${showPath ? 0 : n.depth}`,
    });
    if (n.isGroup && !showPath && !state.filter && !state.search) {
      const caret = svg(ICON.caret, 'caret' + (state.collapsed.has(n.id) ? ' closed' : ''));
      caret.addEventListener('click', e => { e.stopPropagation(); toggleGroup(n.id); });
      row.append(caret);
    } else row.append(h('span', { class: 'caret-sp' }));
    const eye = h('button', { class: 'eye-btn' + (l.hidden ? ' off' : ''), type: 'button',
      title: (l.hidden ? '非表示' : '表示中') + '（クリックで切り替え／Alt+クリックでこれだけ表示）',
      'aria-label': l.hidden ? '非表示（クリックで表示）' : '表示中（クリックで非表示）', 'aria-pressed': String(!l.hidden) });
    eye.append(svg(l.hidden ? ICON.eyeOff : ICON.eyeOn, 'eye'));
    eye.addEventListener('click', e => { e.stopPropagation(); e.altKey ? soloVisibility(n) : toggleVisibility(n); });
    eye.addEventListener('dblclick', e => e.stopPropagation());
    row.append(eye);
    if (n.clipBase) row.append(svg(ICON.clip, 'clip-arrow'));
    if (n.isGroup) row.append(svg(ICON.folder, 'ticon'));
    else {
      const t = h('span', { class: 'thumb', 'data-thumb': n.id });
      row.append(t);
      if (state.thumbs) thumbObserver.observe(t);
    }
    if (l.mask && !n.isGroup) {
      const mt = h('span', { class: 'mask-thumb' + (l.mask.disabled ? ' disabled' : ''), 'data-mthumb': n.id, title: l.mask.disabled ? 'マスク（無効）' : 'レイヤーマスク' });
      row.append(mt);
      if (state.thumbs) thumbObserver.observe(mt);
    }
    const label = showPath ? pathOf(n) : (n.name || '(名称未設定)');
    const nameEl = h('span', { class: 'name', text: label, title: pathOf(n) + '\nダブルクリックで名前を変更' });
    nameEl.addEventListener('dblclick', e => { e.stopPropagation(); select(n.id); startRename(n, nameEl); });
    row.append(nameEl);
    if (!n.isGroup && n.type !== 'adjust') row.append(h('span', { class: 'dims', text: `${layerW(l)}×${layerH(l)}` }));

    const badges = h('span', { class: 'badges' });
    for (const c of CHECKS) {
      if (!n.issues.has(c.key) || !c.badge) continue;
      let text = c.badge;
      if (c.key === 'dup') text += ` ×${n.dupCount}`;
      if (c.key === 'mask') text = l.mask && l.mask.disabled ? 'MASK(無効)' : l.vectorMask && !l.mask ? 'VMASK' : 'MASK';
      if (c.key === 'blend') text = BLEND_JA[l.blendMode] || l.blendMode;
      badges.append(h('span', { class: 'badge ' + c.cls + (c.key === 'mask' ? ' btnlike' : ''), text, title: n.notes[c.key] || c.tip }));
    }
    if (n.clipChildren.length) badges.append(h('span', { class: 'badge c-clip', text: `◀ ${n.clipChildren.length}`, title: `${n.clipChildren.length} 枚のレイヤーがこのレイヤーにクリッピングされています` }));
    row.append(badges);

    row.addEventListener('click', e => select(n.id, false, e.shiftKey ? 'range' : (e.ctrlKey || e.metaKey) ? 'toggle' : 'single'));
    row.addEventListener('mousedown', e => { if (e.shiftKey) e.preventDefault(); }); // Shift+クリックで文字選択しない
    row.addEventListener('dblclick', () => { if (n.isGroup && !state.filter && !state.search) toggleGroup(n.id); });
    return row;
  }

  function toggleGroup(id) {
    if (state.collapsed.has(id)) state.collapsed.delete(id); else state.collapsed.add(id);
    renderTree();
  }
  function pathOf(n) {
    const parts = [];
    for (let p = n; p; p = p.parent) parts.unshift(p.name || '(名称未設定)');
    return parts.join(' / ');
  }

  $('#toggle-all-btn').addEventListener('click', () => {
    if (state.collapsed.size) state.collapsed.clear();
    else state.nodes.filter(n => n.isGroup).forEach(n => state.collapsed.add(n.id));
    renderTree();
  });
  $('#thumb-btn').addEventListener('click', e => {
    state.thumbs = !state.thumbs;
    e.currentTarget.setAttribute('aria-pressed', String(state.thumbs));
    renderTree();
  });

  /* ================= サムネイル（遅延生成） ================= */
  const thumbCache = new Map();
  const thumbQueue = [];
  let thumbBusy = false;
  const thumbObserver = new IntersectionObserver(entries => {
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      thumbObserver.unobserve(e.target);
      thumbQueue.push(e.target);
    }
    pumpThumbs();
  }, { root: null, rootMargin: '200px' });

  function pumpThumbs() {
    if (thumbBusy || !thumbQueue.length) return;
    thumbBusy = true;
    const idle = window.requestIdleCallback || (cb => setTimeout(cb, 16));
    idle(() => {
      const start = performance.now();
      while (thumbQueue.length && performance.now() - start < 24) {
        const el = thumbQueue.shift();
        if (!el.isConnected) continue;
        const isMask = el.hasAttribute('data-mthumb');
        const n = state.byId.get(+(isMask ? el.dataset.mthumb : el.dataset.thumb));
        if (!n) continue;
        const c = getThumb(n, isMask);
        if (c) el.append(cloneCanvas(c));
      }
      thumbBusy = false;
      pumpThumbs();
    });
  }

  function getThumb(n, isMask) {
    const key = n.id + (isMask ? 'm' : '');
    if (thumbCache.has(key)) return thumbCache.get(key);
    let c = null;
    try {
      const data = isMask ? maskPixels(n.layer) : layerPixels(n.layer);
      if (data) c = scaleToCanvas(imageDataToCanvas(data), 60);
    } catch (e) { console.warn('thumb', n.name, e); }
    thumbCache.set(key, c);
    return c;
  }

  function imageDataToCanvas(data) {
    const c = document.createElement('canvas');
    c.width = data.width; c.height = data.height;
    if (!data.width || !data.height) return c;
    let d = data.data;
    if (!(d instanceof Uint8ClampedArray)) {
      // 16/32bit → 8bit 表示用に変換
      const max = d instanceof Float32Array ? 1 : d instanceof Uint16Array ? 65535 : 255;
      const out = new Uint8ClampedArray(d.length);
      for (let i = 0; i < d.length; i++) out[i] = d[i] / max * 255;
      d = out;
    }
    c.getContext('2d').putImageData(new ImageData(d, data.width, data.height), 0, 0);
    return c;
  }
  function scaleToCanvas(src, max) {
    const s = Math.min(1, max / Math.max(src.width, src.height, 1));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(src.width * s));
    c.height = Math.max(1, Math.round(src.height * s));
    const ctx = c.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(src, 0, 0, c.width, c.height);
    return c;
  }
  function cloneCanvas(src) {
    const c = document.createElement('canvas');
    c.width = src.width; c.height = src.height;
    c.getContext('2d').drawImage(src, 0, 0);
    return c;
  }

  /* ================= 差分情報 ================= */
  function diffLines() {
    const lines = [];
    const visit = (n, depth) => {
      if (depth > 2) return;
      const layers = n.children.filter(c => !c.isGroup).length;
      lines.push({ depth, name: n.name || '(名称未設定)', count: layers });
      n.children.filter(c => c.isGroup).forEach(c => visit(c, depth + 1));
    };
    state.roots.filter(n => n.isGroup).forEach(n => visit(n, 0));
    return lines;
  }
  function renderDiff() {
    const box = $('#diff-list');
    box.innerHTML = '';
    const lines = diffLines();
    if (!lines.length) { box.append(h('div', { class: 'empty-state', text: 'ルート直下にフォルダがないため、差分情報はありません。' })); return; }
    for (const ln of lines) {
      box.append(h('div', { class: 'diff-item', style: `padding-left:${10 + ln.depth * 20}px` },
        h('span', { text: ln.name }), ln.count ? h('b', { text: `${ln.count}種類` }) : h('span', { class: 'muted', text: '—' })));
    }
  }
  const diffText = () => diffLines().map(l => `${'　'.repeat(l.depth)}${l.name}${l.count ? `：${l.count}種類` : ''}`).join('\n');

  /* ================= 選択 & 詳細 ================= */
  // mode: 'single'（通常クリック）/ 'toggle'（Ctrl+クリック）/ 'range'（Shift+クリック）
  function select(id, scroll, mode = 'single') {
    if (mode === 'toggle') {
      if (state.multi.has(id)) state.multi.delete(id); else state.multi.add(id);
      state.anchor = id;
    } else if (mode === 'range' && state.anchor != null) {
      const ids = $$('.row', ui.tree).map(r => +r.dataset.id);
      const a = ids.indexOf(state.anchor), b = ids.indexOf(id);
      if (a >= 0 && b >= 0) {
        state.multi.clear();
        ids.slice(Math.min(a, b), Math.max(a, b) + 1).forEach(x => state.multi.add(x));
      }
    } else {
      state.multi.clear();
      state.multi.add(id);
      state.anchor = id;
    }
    state.selected = id;
    $$('.row', ui.tree).forEach(r => r.classList.toggle('sel', state.multi.has(+r.dataset.id)));
    const row = ui.tree.querySelector(`.row[data-id="${id}"]`);
    if (row && scroll) row.scrollIntoView({ block: 'nearest' });
    renderDetail();
    renderNamer();
    drawPreview();
  }

  function renderDetail() {
    const box = ui.detail;
    const ctl = box.querySelector(':scope > .card-ctl'); // パネル移動ボタンは残す
    box.innerHTML = '';
    if (ctl) box.append(ctl);
    const n = state.byId.get(state.selected);
    if (!n) { box.append(h('p', { class: 'muted empty-detail', text: 'レイヤーをクリックすると詳細を表示します。' })); return; }
    const l = n.layer;
    const typeJa = { group: 'フォルダ', pixel: '通常レイヤー', adjust: '調整/塗りつぶし', text: 'テキスト', smart: 'スマートオブジェクト' }[n.type];

    const renamedFrom = state.renames.get(n.id);
    box.append(
      h('div', { class: 'title-row' },
        h('h4', { class: 'detail-title', text: n.name || '(名称未設定)', title: 'ダブルクリック または F2 で名前を変更', ondblclick: () => startRename(n) }),
        h('button', { class: 'btn btn-sm', text: '名前を変更', onclick: () => startRename(n) })),
      h('div', { class: 'path', text: pathOf(n) }),
      h('div', { class: 'detail-actions' },
        h('button', { class: 'btn btn-sm', text: '複製', title: 'Ctrl+J', onclick: duplicateLayers }),
        h('button', { class: 'btn btn-sm', text: 'フォルダにまとめる', title: 'Ctrl+G', onclick: groupSelected }),
        h('button', { class: 'btn btn-sm', text: '消しゴム', title: canErase(n) ? '消しゴムでピクセルを消します' : '8bitの通常レイヤーのみ使えます', disabled: !canErase(n), onclick: () => openEraser(n) }),
        h('button', { class: 'btn btn-sm btn-danger', text: '削除', title: 'Delete', onclick: deleteSelected })));
    if (renamedFrom != null) {
      box.append(h('div', { class: 'callout' }, `元の名前「${renamedFrom || '(名称未設定)'}」から変更しました。保存時に反映されます。 `,
        h('a', { href: '#', text: '元に戻す', onclick: e => { e.preventDefault(); renameNode(n, renamedFrom); } })));
    }

    const props = h('dl', { class: 'props' });
    const add = (k, v) => props.append(h('dt', { text: k }), h('dd', { text: v }));
    add('種類', typeJa);
    if (!n.isGroup) {
      add('サイズ', `${layerW(l)} × ${layerH(l)} px`);
      add('位置', `x ${l.left || 0}, y ${l.top || 0}`);
    } else add('中身', `${n.children.filter(c => !c.isGroup).length} レイヤー / ${n.children.filter(c => c.isGroup).length} フォルダ`);
    add('表示', (l.hidden ? '非表示' : n.parent && isEffectivelyHidden(n.parent) ? '表示（親フォルダが非表示）' : '表示') + (state.visChanges.has(n.id) ? '　※変更済み' : ''));
    add('不透明度', `${Math.round((l.opacity ?? 1) * 100)}%` + (l.fillOpacity != null && l.fillOpacity < 0.999 ? ` ／ 塗り ${Math.round(l.fillOpacity * 100)}%` : ''));
    add('描画モード', BLEND_JA[l.blendMode] || l.blendMode || '通常');
    if (n.clipBase) add('クリップ先', n.clipBase.name || '(名称未設定)');
    if (n.clipChildren.length) add('クリップ元', `${n.clipChildren.length} 枚がクリッピング中`);
    box.append(props);

    const issues = [...n.issues].filter(k => k !== 'hidden');
    if (issues.length) {
      box.append(h('ul', { class: 'issue-list' }, issues.flatMap(k => k === 'compat'
        ? n.notes.compat.map(msg => h('li', {}, h('span', { class: 'chip ' + CHECK[k].cls, text: CHECK[k].badge }), h('span', { text: msg })))
        : [h('li', {}, h('span', { class: 'chip ' + CHECK[k].cls, text: CHECK[k].badge || CHECK[k].label }),
          h('span', { text: (n.notes[k] ? n.notes[k] + '。' : '') + (k === 'dup' ? `同名が ${n.dupCount} 件あります。` : '') + CHECK[k].tip }))])));
    }

    if (n.clipChildren.length) {
      box.append(h('div', { class: 'section-sub' }, h('span', { class: 'chip c-clip', text: 'CLIP' }), 'このレイヤーにクリップされているレイヤー'));
      box.append(h('ul', { class: 'clip-list' }, n.clipChildren.slice().reverse().map(c => h('li', {}, h('a', { href: '#', text: c.name || '(名称未設定)', onclick: e => { e.preventDefault(); revealAndSelect(c); } })))));
    }

    // 画像 & マスク
    if (!n.isGroup) {
      const pair = h('div', { class: 'img-pair' });
      const imgBox = h('div', { class: 'img-box checker' }, h('span', { class: 'cap', text: 'レイヤー' }));
      try {
        const d = layerPixels(l);
        if (d) imgBox.prepend(scaleToCanvas(imageDataToCanvas(d), 320));
      } catch (e) { console.warn(e); }
      pair.append(imgBox);
      if (l.mask) {
        const mBox = h('div', { class: 'img-box mask-bg' }, h('span', { class: 'cap', text: l.mask.disabled ? 'マスク（無効）' : 'マスク' }));
        try {
          const md = maskPixels(l);
          if (md) mBox.prepend(scaleToCanvas(imageDataToCanvas(md), 320));
          else mBox.style.background = l.mask.defaultColor ? '#fff' : '#000';
        } catch (e) { console.warn(e); }
        pair.append(mBox);
      }
      box.append(h('div', { class: 'section-sub', text: '画像' }), pair);
    }

    if (hasMask(l)) {
      const pend = state.pending.get(n.id);
      box.append(h('div', { class: 'section-sub' }, h('span', { class: 'chip c-mask', text: 'MASK' }), 'マスクの処理'));
      const parts = [];
      if (l.mask) parts.push(`ピクセルマスク${l.mask.disabled ? '（無効）' : ''}`);
      if (l.vectorMask) parts.push('ベクトルマスク');
      box.append(h('p', { class: 'muted small', style: 'margin:0', text: parts.join(' + ') + (n.isGroup ? '（フォルダのマスクは削除のみ対応）' : '') }));
      box.append(h('div', { class: 'actions' },
        h('button', { class: 'btn btn-sm' + (pend === 'apply' ? ' btn-primary' : ''), text: 'マスクを適用', disabled: !canApplyMask(n),
          title: '見えている部分だけを残し、マスクを描画に焼き込みます', onclick: () => { state.pending.set(n.id, 'apply'); afterPendingChange(); } }),
        h('button', { class: 'btn btn-sm btn-danger' + (pend === 'delete' ? ' btn-primary' : ''), text: 'マスクを削除',
          title: 'マスクを捨てます（隠れていた部分が見えるようになります）', onclick: () => { state.pending.set(n.id, 'delete'); afterPendingChange(); } }),
        pend ? h('button', { class: 'btn btn-sm btn-ghost', text: '取り消し', onclick: () => { state.pending.delete(n.id); afterPendingChange(); } }) : null,
      ));
      if (pend) box.append(h('div', { class: 'callout', text: `保存時にマスクを${pend === 'apply' ? '適用' : '削除'}します。右上の「修正版PSDを保存」で書き出してください。` }));
      if (l.vectorMask && pend === 'apply') box.append(h('p', { class: 'muted small', text: '※ベクトルマスクは適用できないため削除されます。' }));
    }
  }

  function revealAndSelect(n) {
    if (state.filter || state.search) { state.filter = null; state.search = ''; ui.search.value = ''; renderChecks(); }
    for (let p = n.parent; p; p = p.parent) state.collapsed.delete(p.id);
    renderTree();
    select(n.id, true);
  }

  function canApplyMask(n) {
    const l = n.layer;
    return !n.isGroup && !!l.mask && !l.mask.disabled && n.type === 'pixel' && (state.psd.bitsPerChannel || 8) === 8;
  }

  function afterPendingChange() {
    renderPending();
    renderTree();
    renderDetail();
  }
  function renderPending() {
    const n = changeCount();
    const isClip = state.source === 'clip';
    ui.pendingCount.textContent = n;
    ui.pendingCount.classList.toggle('hidden', isClip && !n);
    $('#export-label').textContent = isClip ? 'PSDに変換して保存' : '修正版PSDを保存';
    ui.exportBtn.disabled = !(isClip || n);
    scheduleAutosave();
  }

  /* ================= 名前の変更 ================= */
  // 名前変更はすべてここを通す（保存待ちの管理と「元に戻す」の記録）
  function setName(n, name) {
    const original = state.renames.has(n.id) ? state.renames.get(n.id) : n.name;
    n.name = name;
    n.layer.name = name;
    if (name === original) state.renames.delete(n.id);
    else state.renames.set(n.id, original);
  }
  function refreshAfterRename() {
    runChecks();
    renderChecks();
    renderPending();
    renderTree();
    renderDetail();
    renderNamer();
  }
  // changes: [{ n, name }]。実際に変わった件数を返す
  function applyNames(changes, label) {
    const done = [];
    for (const { n, name } of changes) {
      if (name === n.name || !name.trim()) continue;
      done.push({ id: n.id, before: n.name, after: name });
      setName(n, name);
    }
    if (done.length) {
      pushHistory({ kind: 'name', label, changes: done });
    }
    refreshAfterRename();
    return done.length;
  }
  function renameNode(n, newName) {
    applyNames([{ n, name: newName }], '名前の変更');
  }
  /* ================= 表示／非表示 ================= */
  function setHidden(n, hidden) {
    const original = state.visChanges.has(n.id) ? state.visChanges.get(n.id) : !!n.layer.hidden;
    n.layer.hidden = hidden;
    if (hidden === original) state.visChanges.delete(n.id);
    else state.visChanges.set(n.id, original);
  }
  // changes: [{ n, hidden }]
  function applyVisibility(changes, label) {
    const done = [];
    for (const { n, hidden } of changes) {
      if (!!n.layer.hidden === hidden) continue;
      done.push({ id: n.id, before: !!n.layer.hidden, after: hidden });
      setHidden(n, hidden);
    }
    if (done.length) {
      pushHistory({ kind: 'vis', label, changes: done });
      refreshAfterVisibility();
    }
    return done.length;
  }
  function toggleVisibility(n) {
    const hidden = !n.layer.hidden;
    // 選択中の複数レイヤーの目を押したら、まとめて切り替える
    const targets = state.multi.size > 1 && state.multi.has(n.id) ? [...state.multi].map(id => state.byId.get(id)).filter(Boolean) : [n];
    applyVisibility(targets.map(t => ({ n: t, hidden })), hidden ? '非表示' : '表示');
  }
  // Photoshop の Alt+クリック：同じ階層の他のレイヤーを隠してこれだけ表示（もう一度で元に戻す）
  function soloVisibility(n) {
    const siblings = n.parent ? n.parent.children : state.roots;
    const others = siblings.filter(s => s !== n);
    const last = state.history[state.history.length - 1];
    if (last && last.kind === 'vis' && last.soloId === n.id) { undo(); return; }
    const count = applyVisibility([{ n, hidden: false }, ...others.map(s => ({ n: s, hidden: true }))], `「${n.name || '(名称未設定)'}」だけ表示`);
    if (count) state.history[state.history.length - 1].soloId = n.id;
  }
  let visTimer = 0;
  function refreshAfterVisibility() {
    runChecks();
    renderChecks();
    renderPending();
    renderTree();
    renderDetail();
    // 続けて何度も押したときに毎回合成し直さないよう、少し待ってからプレビューを更新
    clearTimeout(visTimer);
    visTimer = setTimeout(buildComposite, 250);
  }

  /* ================= レイヤー編集（複製・削除・コピー＆ペースト） ================= */
  const copyImageData = d => new ImageData(new Uint8ClampedArray(d.data), d.width, d.height);
  // ピクセルは rawData（圧縮済み）を共有しても安全なよう、チャンネル配列だけ複製する
  function cloneLayer(l) {
    const c = { ...l };
    delete c.id;
    if (l.rawData) c.rawData = { ...l.rawData, channels: l.rawData.channels.map(ch => ({ ...ch })) };
    if (l.imageData) c.imageData = copyImageData(l.imageData);
    if (l.mask) { c.mask = { ...l.mask }; if (l.mask.imageData) c.mask.imageData = copyImageData(l.mask.imageData); }
    if (l.realMask) c.realMask = { ...l.realMask };
    if (l.children) c.children = l.children.map(cloneLayer);
    return c;
  }
  const siblingsOf = n => (n.parent ? n.parent.layer.children : state.psd.children);
  // 選択中のうち、親フォルダも選択されているものは除く（上から順）
  function topSelected() {
    const sel = selectedNodes();
    const set = new Set(sel.map(n => n.id));
    return sel.filter(n => { for (let p = n.parent; p; p = p.parent) if (set.has(p.id)) return false; return true; });
  }
  // 編集を記録して画面を作り直す
  function commitEdit(label, undoFn, redoFn) {
    pushHistory({ kind: 'fn', label, undo: undoFn, redo: redoFn });
    state.edits++;
    afterStructure();
  }
  // 階層（各フォルダの children 配列）を丸ごと写し取って、元に戻す／やり直しに使う
  function treeArrays() {
    const out = [];
    const walk = a => { out.push(a); for (const l of a) if (l.children) walk(l.children); };
    walk(state.psd.children || (state.psd.children = []));
    return out;
  }
  const snapTree = () => new Map(treeArrays().map(a => [a, a.slice()]));
  const restoreTree = snap => { for (const [a, c] of snap) a.splice(0, a.length, ...c); };
  // mutate() で階層を変更し、記録する（false を返したら取り消し扱い）
  function structEdit(label, mutate) {
    const before = snapTree();
    if (mutate() === false) { restoreTree(before); return false; }
    const after = snapTree();
    commitEdit(label, () => restoreTree(before), () => restoreTree(after));
    return true;
  }
  let structTimer = 0;
  function afterStructure() {
    buildModel();
    for (const id of [...state.multi]) if (!state.byId.has(id)) state.multi.delete(id);
    if (!state.byId.has(state.selected)) state.selected = state.multi.size ? [...state.multi][0] : null;
    renderAll();
    clearTimeout(structTimer);
    structTimer = setTimeout(buildComposite, 250);
  }
  // layers を target の上（同じフォルダ内）に入れる。target が無ければ一番上
  function insertAbove(target, layers) {
    const arr = target ? siblingsOf(target) : state.psd.children || (state.psd.children = []);
    const idx = target ? arr.indexOf(target.layer) + 1 : arr.length;
    arr.splice(idx, 0, ...layers);
  }
  function selectLayers(layers) {
    state.multi.clear();
    for (const l of layers) { const id = idOf(l); state.multi.add(id); state.selected = id; }
    state.anchor = state.selected;
  }

  function duplicateLayers() {
    const targets = topSelected();
    if (!targets.length) { toast('複製するレイヤーを選択してください'); return; }
    const made = [];
    selectLayers([]);
    structEdit(`複製（${targets.length}件）`, () => {
      for (const n of targets) {
        const c = cloneLayer(n.layer);
        c.name = (n.name || 'レイヤー') + ' のコピー';
        insertAbove(n, [c]);
        made.push(c);
      }
      selectLayers(made);
    });
    toast(`${made.length} 件を複製しました`);
  }

  function deleteNodes(nodes, label) {
    if (!nodes.length) return 0;
    let count = 0;
    structEdit(label, () => {
      for (const n of nodes) {
        const arr = siblingsOf(n), i = arr.indexOf(n.layer);
        if (i >= 0) { arr.splice(i, 1); count++; }
      }
    });
    return count;
  }
  function deleteSelected() {
    const targets = topSelected();
    if (!targets.length) return;
    const n = deleteNodes(targets, `削除（${targets.length}件）`);
    toast(`${n} 件を削除しました（Ctrl+Z で元に戻せます）`);
  }
  function deleteEmptyLayers() {
    const targets = state.nodes.filter(n => n.issues.has('empty') || n.issues.has('emptyGroup'));
    if (!targets.length) { toast('空白レイヤーはありません'); return; }
    const set = new Set(targets.map(n => n.id));
    const top = targets.filter(n => { for (let p = n.parent; p; p = p.parent) if (set.has(p.id)) return false; return true; });
    const count = deleteNodes(top, `空白レイヤーを削除（${targets.length}件）`);
    toast(`空白レイヤー・空フォルダ ${targets.length} 件を削除しました（Ctrl+Z で元に戻せます）`);
    return count;
  }

  function copyLayers(cut) {
    const targets = topSelected();
    if (!targets.length) return null;
    const text = targets.map(n => n.name).join('\n');
    state.clipboard = { layers: targets.map(n => cloneLayer(n.layer)), psd: state.psd, text };
    if (cut) deleteNodes(targets, `切り取り（${targets.length}件）`);
    toast(`${targets.length} 件を${cut ? '切り取り' : 'コピー'}しました（Ctrl+V で貼り付け）`);
    return text;
  }
  const sameFormat = (a, b) => (a.bitsPerChannel || 8) === (b.bitsPerChannel || 8) && (a.colorMode ?? 3) === (b.colorMode ?? 3);
  function pasteLayers() {
    const cb = state.clipboard;
    if (!cb) return false;
    if (cb.psd !== state.psd && !sameFormat(cb.psd, state.psd)) { toast('色モード／ビット数が違うファイルには貼り付けられません', 'error'); return true; }
    const target = state.byId.get(state.selected) || null;
    const layers = cb.layers.slice().reverse().map(cloneLayer); // children は下→上の順
    structEdit(`貼り付け（${layers.length}件）`, () => { insertAbove(target, layers); selectLayers(layers); });
    toast(`${layers.length} 件を貼り付けました`);
    return true;
  }
  // 画像（スクショ等）の貼り付け → 新しいレイヤー（キャンバス中央に配置）
  async function pasteImage(blob) {
    if ((state.psd.bitsPerChannel || 8) !== 8 || (state.psd.colorMode ?? 3) !== 3) { toast('画像の貼り付けは 8bit RGB のファイルのみ対応しています', 'error'); return; }
    const bmp = await createImageBitmap(blob);
    const c = document.createElement('canvas');
    c.width = bmp.width; c.height = bmp.height;
    const ctx = c.getContext('2d');
    ctx.drawImage(bmp, 0, 0);
    const left = Math.round((state.psd.width - bmp.width) / 2), top = Math.round((state.psd.height - bmp.height) / 2);
    const layer = { name: '貼り付け画像', left, top, right: left + bmp.width, bottom: top + bmp.height,
      blendMode: 'normal', opacity: 1, imageData: ctx.getImageData(0, 0, bmp.width, bmp.height) };
    const target = state.byId.get(state.selected) || null;
    structEdit('画像の貼り付け', () => { insertAbove(target, [layer]); selectLayers([layer]); });
    toast(`画像を新しいレイヤーとして貼り付けました（${bmp.width}×${bmp.height}）`);
  }
  const canEditTree = () => !ui.dash.classList.contains('hidden') && viewer.el.classList.contains('hidden')
    && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName) && !String(window.getSelection() || '');
  document.addEventListener('copy', e => {
    if (!canEditTree() || !state.selected) return;
    const text = copyLayers(false);
    if (text != null) { e.preventDefault(); e.clipboardData.setData('text/plain', text); }
  });
  document.addEventListener('cut', e => {
    if (!canEditTree() || !state.selected) return;
    const text = copyLayers(true);
    if (text != null) { e.preventDefault(); e.clipboardData.setData('text/plain', text); }
  });
  document.addEventListener('paste', e => {
    if (!canEditTree() || !state.psd) return;
    const img = [...(e.clipboardData ? e.clipboardData.items : [])].find(i => i.kind === 'file' && i.type.startsWith('image/'));
    if (img) { e.preventDefault(); pasteImage(img.getAsFile()).catch(err => { console.error(err); toast('画像を貼り付けられませんでした', 'error'); }); return; }
    const text = e.clipboardData && e.clipboardData.getData('text/plain');
    // 別の場所で文字をコピーした後は、古いレイヤーを貼り付けない
    if (state.clipboard && (!text || text === state.clipboard.text)) { e.preventDefault(); pasteLayers(); }
  });
  document.addEventListener('keydown', e => {
    if (!canEditTree() || !state.psd) return;
    const mod = e.ctrlKey || e.metaKey;
    if ((e.key === 'Delete' || e.key === 'Backspace') && !mod && state.selected) { e.preventDefault(); deleteSelected(); }
    else if (mod && e.key.toLowerCase() === 'j') { e.preventDefault(); duplicateLayers(); }
  });

  /* ================= ドラッグで並べ替え／フォルダにまとめる ================= */
  let dragNodes = null;
  const dropMarks = ['drop-above', 'drop-below', 'drop-into'];
  const clearDrop = () => $$('.row.drop-above, .row.drop-below, .row.drop-into', ui.tree).forEach(r => r.classList.remove(...dropMarks));
  const isInside = (n, list) => list.some(d => { for (let p = n; p; p = p.parent) if (p === d) return true; return false; });
  function dropZone(e, row, n) {
    const r = row.getBoundingClientRect();
    const y = (e.clientY - r.top) / r.height;
    if (n.isGroup) return y < 0.28 ? 'above' : y > 0.72 ? (state.collapsed.has(n.id) || !n.children.length ? 'below' : 'into') : 'into';
    return y < 0.5 ? 'above' : 'below';
  }
  ui.tree.addEventListener('dragstart', e => {
    const row = e.target.closest && e.target.closest('.row');
    if (!row || state.filter || state.search) { e.preventDefault(); return; }
    const id = +row.dataset.id;
    if (!state.multi.has(id)) select(id);
    dragNodes = topSelected();
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragNodes.map(n => n.name).join('\n'));
    requestAnimationFrame(() => dragNodes && dragNodes.forEach(n => { const r = ui.tree.querySelector(`.row[data-id="${n.id}"]`); if (r) r.classList.add('drag-src'); }));
  });
  ui.tree.addEventListener('dragover', e => {
    if (!dragNodes) return;
    const row = e.target.closest('.row');
    clearDrop();
    e.stopPropagation(); // ファイル用のドロップ処理に渡さない（置けない場所では「禁止」カーソルにする）
    if (!row) return;
    const n = state.byId.get(+row.dataset.id);
    if (!n || isInside(n, dragNodes)) return; // 自分自身や自分の中には入れられない
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    row.classList.add('drop-' + dropZone(e, row, n));
  });
  ui.tree.addEventListener('dragleave', e => { if (!ui.tree.contains(e.relatedTarget)) clearDrop(); });
  ui.tree.addEventListener('drop', e => {
    if (!dragNodes) return;
    e.preventDefault();
    const row = e.target.closest('.row');
    clearDrop();
    const n = row && state.byId.get(+row.dataset.id);
    if (n && !isInside(n, dragNodes)) moveNodes(dragNodes, n, dropZone(e, row, n));
    dragNodes = null;
  });
  ui.tree.addEventListener('dragend', () => { dragNodes = null; clearDrop(); $$('.drag-src', ui.tree).forEach(r => r.classList.remove('drag-src')); });

  // nodes（上から順）を target の上／下／中（一番上）へ移動
  function moveNodes(nodes, target, zone) {
    const layers = nodes.map(n => n.layer);
    const ok = structEdit(`移動（${nodes.length}件）`, () => {
      for (const n of nodes) { const arr = siblingsOf(n); arr.splice(arr.indexOf(n.layer), 1); }
      let arr, idx;
      if (zone === 'into') { arr = target.layer.children; idx = arr.length; }
      else { arr = siblingsOf(target); const i = arr.indexOf(target.layer); idx = zone === 'above' ? i + 1 : i; }
      arr.splice(idx, 0, ...layers.slice().reverse()); // children は下→上の順
      if (zone === 'into') state.collapsed.delete(target.id);
    });
    if (ok) toast(`${nodes.length} 件を${zone === 'into' ? `「${target.name}」の中へ` : ''}移動しました`);
  }

  function groupSelected() {
    const targets = topSelected();
    if (!targets.length) { toast('まとめるレイヤーを選択してください'); return; }
    const group = { name: 'フォルダー', children: [], opened: true, blendMode: 'pass through', opacity: 1 };
    structEdit(`フォルダにまとめる（${targets.length}件）`, () => {
      insertAbove(targets[0], [group]);
      for (const n of targets) { const arr = siblingsOf(n); arr.splice(arr.indexOf(n.layer), 1); }
      group.children = targets.map(n => n.layer).reverse();
      selectLayers([group]);
    });
    const g = state.byId.get(idOf(group));
    if (g) setTimeout(() => startTreeRename(g), 0); // そのまま名前を入力できるように
  }
  function ungroupSelected() {
    const groups = topSelected().filter(n => n.isGroup);
    if (!groups.length) { toast('解除するフォルダを選択してください'); return; }
    const freed = [];
    structEdit(`フォルダを解除（${groups.length}件）`, () => {
      for (const n of groups) {
        const arr = siblingsOf(n), i = arr.indexOf(n.layer);
        arr.splice(i, 1, ...n.layer.children);
        freed.push(...n.layer.children);
      }
      selectLayers(freed);
    });
  }
  document.addEventListener('keydown', e => {
    if (!canEditTree() || !state.psd || !(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== 'g') return;
    e.preventDefault();
    e.shiftKey ? ungroupSelected() : groupSelected();
  });

  /* 右クリックメニュー */
  const ctxMenu = h('div', { class: 'ctx-menu hidden', role: 'menu' });
  document.body.append(ctxMenu);
  const hideCtx = () => ctxMenu.classList.add('hidden');
  function showCtxMenu(x, y, n) {
    const items = [
      ['名前を変更', 'F2', () => startTreeRename(n)],
      [n.layer.hidden ? '表示する' : '非表示にする', '', () => toggleVisibility(n)],
      null,
      ['複製', 'Ctrl+J', duplicateLayers],
      ['フォルダにまとめる', 'Ctrl+G', groupSelected],
      ['フォルダを解除', 'Ctrl+Shift+G', ungroupSelected, !n.isGroup],
      ['コピー', 'Ctrl+C', () => copyLayers(false)],
      ['切り取り', 'Ctrl+X', () => copyLayers(true)],
      ['貼り付け', 'Ctrl+V', pasteLayers, !state.clipboard],
      null,
      ['消しゴムで編集', '', () => openEraser(n), !canErase(n)],
      ['削除', 'Delete', deleteSelected, false, 'danger'],
    ];
    ctxMenu.innerHTML = '';
    for (const it of items) {
      if (!it) { ctxMenu.append(h('div', { class: 'ctx-sep' })); continue; }
      const [label, key, fn, disabled, cls] = it;
      ctxMenu.append(h('button', { class: 'ctx-item' + (cls ? ' ' + cls : ''), role: 'menuitem', disabled: !!disabled,
        onclick: () => { hideCtx(); fn(); } }, h('span', { text: label }), h('kbd', { text: key })));
    }
    ctxMenu.classList.remove('hidden');
    const r = ctxMenu.getBoundingClientRect();
    ctxMenu.style.left = Math.min(x, innerWidth - r.width - 8) + 'px';
    ctxMenu.style.top = Math.min(y, innerHeight - r.height - 8) + 'px';
  }
  ui.tree.addEventListener('contextmenu', e => {
    const row = e.target.closest('.row');
    if (!row) return;
    e.preventDefault();
    const id = +row.dataset.id;
    if (!state.multi.has(id)) select(id);
    showCtxMenu(e.clientX, e.clientY, state.byId.get(id));
  });
  document.addEventListener('pointerdown', e => { if (!ctxMenu.contains(e.target)) hideCtx(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') hideCtx(); });
  window.addEventListener('blur', hideCtx);
  document.addEventListener('scroll', hideCtx, true);

  /* ================= 元に戻す／やり直し ================= */
  function pushHistory(entry) {
    state.history.push(entry);
    if (state.history.length > 100) state.history.shift();
    state.future = [];
    renderHistory();
  }
  // dir: 'undo' | 'redo'
  function stepHistory(entry, dir) {
    if (entry.kind === 'fn') {
      entry[dir]();
      state.edits = Math.max(0, state.edits + (dir === 'undo' ? -1 : 1));
      afterStructure();
      return;
    }
    const list = dir === 'undo' ? entry.changes.slice().reverse() : entry.changes;
    for (const c of list) {
      const n = state.byId.get(c.id);
      const v = dir === 'undo' ? c.before : c.after;
      if (n) entry.kind === 'vis' ? setHidden(n, v) : setName(n, v);
    }
    if (entry.kind === 'vis') refreshAfterVisibility(); else refreshAfterRename();
  }
  function undo(quiet) {
    const last = state.history.pop();
    if (!last) { if (!quiet) toast('元に戻せる操作はありません'); return false; }
    stepHistory(last, 'undo');
    state.future.push(last);
    renderHistory();
    if (!quiet) toast(`元に戻しました：${last.label}`);
    return true;
  }
  function redo(quiet) {
    const next = state.future.pop();
    if (!next) { if (!quiet) toast('やり直せる操作はありません'); return false; }
    stepHistory(next, 'redo');
    state.history.push(next);
    renderHistory();
    if (!quiet) toast(`やり直しました：${next.label}`);
    return true;
  }
  const undoRename = undo;
  // 履歴の一覧（クリックした時点まで戻す／進める）
  const historyPop = $('#history-pop');
  function renderHistory() {
    const btn = $('#history-btn');
    if (btn) btn.disabled = !state.history.length && !state.future.length;
    $('#nm-undo').disabled = !state.history.length;
    $('#nm-undo').textContent = state.history.length ? `元に戻す：${state.history[state.history.length - 1].label}` : '元に戻す';
    if (!historyPop || historyPop.classList.contains('hidden')) return;
    historyPop.innerHTML = '';
    const goTo = k => {
      while (state.history.length > k && undo(true));
      while (state.history.length < k && redo(true));
      toast(k ? `「${state.history[k - 1].label}」の後まで戻しました` : '最初の状態に戻しました');
    };
    const items = [{ label: '開いたときの状態', k: 0 }, ...state.history.map((e, i) => ({ label: e.label, k: i + 1 })),
      ...state.future.slice().reverse().map((e, i) => ({ label: e.label, k: state.history.length + i + 1, future: true }))];
    historyPop.append(h('div', { class: 'hist-head' }, h('span', { text: '操作履歴' }),
      h('span', { class: 'muted small', text: 'クリックでその時点に戻す' })));
    const list = h('div', { class: 'hist-list' });
    for (const it of items) {
      const cur = it.k === state.history.length;
      list.append(h('button', { class: 'hist-item' + (cur ? ' current' : '') + (it.future ? ' future' : ''), type: 'button',
        onclick: () => goTo(it.k) }, h('span', { class: 'hist-dot' }), h('span', { text: it.label })));
    }
    historyPop.append(list,
      h('div', { class: 'hist-foot' },
        h('button', { class: 'btn btn-sm', text: '↶ 元に戻す', disabled: !state.history.length, onclick: () => undo() }),
        h('button', { class: 'btn btn-sm', text: '↷ やり直し', disabled: !state.future.length, onclick: () => redo() })));
    const cur = $('.hist-item.current', historyPop);
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  }
  $('#history-btn').addEventListener('click', e => {
    e.stopPropagation();
    historyPop.classList.toggle('hidden');
    renderHistory();
  });
  document.addEventListener('pointerdown', e => {
    if (!historyPop.classList.contains('hidden') && !historyPop.contains(e.target) && !e.target.closest('#history-btn')) historyPop.classList.add('hidden');
  });

  // target（名前の表示要素）を入力欄に置き換えて編集する
  function startRename(n, target) {
    target = target || $('.detail-title', ui.detail);
    if (!n || !target) return;
    const inTree = target.classList.contains('name');
    const row = target.closest('.row');
    if (row) row.draggable = false; // 入力中は文字を選択できるように
    const input = h('input', { class: inTree ? 'tree-rename' : 'rename-input', type: 'text', 'aria-label': 'レイヤー名', spellcheck: 'false' });
    input.value = n.name;
    let finished = false;
    const finish = commit => {
      if (finished) return;
      finished = true;
      if (commit && input.value !== n.name) renameNode(n, input.value);
      else if (inTree) input.replaceWith(target);
      else renderDetail();
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if (e.isComposing) return;
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    ['click', 'dblclick', 'mousedown'].forEach(ev => input.addEventListener(ev, e => e.stopPropagation()));
    input.addEventListener('blur', () => finish(true));
    target.replaceWith(input);
    input.focus();
    input.select();
  }
  function startTreeRename(n) {
    const row = ui.tree.querySelector(`.row[data-id="${n.id}"]`);
    const span = row && $('.name', row);
    if (span) { row.scrollIntoView({ block: 'nearest' }); startRename(n, span); }
    else startRename(n);
  }

  /* ================= 命名ツール（Photoshop プラグイン「レイヤー自動命名」の移植） ================= */
  const SEP = ' ';
  const STAMP_GROUPS = { R: ['R', 'L'], L: ['R', 'L'], 線画: ['線画', '塗り'], 塗り: ['線画', '塗り'] };
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // 「未命名」とみなす名前（プラグインの判定 + CSP/Photoshop の既定名）
  function isUnnamed(name) {
    const s = (name || '').trim();
    return !s || /^レイヤー/.test(s) || /^Layer\b/i.test(s) || /^(フォルダー|フォルダ|グループ|group)\s*\d*$/i.test(s)
      || /のコピー/.test(s) || /\bcopy\b/i.test(s) || DEFAULT_NAME_RE.test(s);
  }

  // 選択中のノード（ツリーの表示順＝上から）
  function selectedNodes() {
    return state.nodes.filter(n => state.multi.has(n.id));
  }
  function descendants(list, out = []) {
    for (const n of list) { out.push(n); if (n.isGroup) descendants(n.children, out); }
    return out;
  }

  function nmAutoNumber() {
    const sel = selectedNodes();
    let groups = sel.filter(n => n.isGroup);
    // レイヤーだけ選んでいる場合は、その親フォルダーを対象にする
    if (!groups.length) groups = [...new Set(sel.map(n => n.parent).filter(Boolean))];
    if (!groups.length) { toast('フォルダーを選択してください（中のレイヤーを選んでもOK）', 'error'); return; }
    if ($('#nm-auto-deep').checked) groups = [...new Set(groups.flatMap(g => [g, ...descendants(g.children).filter(c => c.isGroup)]))];
    // 親から順に処理し、同じ操作で付いた新しいフォルダー名を子の連番にも使う
    groups.sort((a, b) => a.depth - b.depth);
    const next = new Map(); // node -> この操作で付ける名前
    const nameOf = n => next.has(n) ? next.get(n) : n.name;
    for (const g of groups) {
      const base = nameOf(g).trim();
      if (!base) continue;
      const numRe = new RegExp('^' + escapeRe(base) + escapeRe(SEP) + '(\\d+)$');
      let counter = 0;
      for (const c of g.children) { const m = nameOf(c).match(numRe); if (m) counter = Math.max(counter, +m[1]); }
      for (const c of g.children) if (isUnnamed(nameOf(c))) next.set(c, base + SEP + (++counter));
    }
    const k = applyNames([...next].map(([n, name]) => ({ n, name })), '連番命名');
    toast(k ? `${k} 個のレイヤーに連番を付けました` : '対象の未命名レイヤーが見つかりませんでした');
  }

  function nmStamp(word) {
    const sel = selectedNodes();
    if (!sel.length) { toast('レイヤーまたはフォルダーを選択してください', 'error'); return; }
    const group = STAMP_GROUPS[word] || [word];
    const suffixRe = new RegExp(escapeRe(SEP) + '(' + group.map(escapeRe).join('|') + ')$');
    const k = applyNames(sel.map(n => ({ n, name: n.name.replace(suffixRe, '') + SEP + word })), `スタンプ「${word}」`);
    toast(`${k} 個に「${word}」を付けました`);
  }

  function nmCollapseSpaces() {
    const sel = selectedNodes();
    const targets = sel.length ? sel : state.nodes;
    const k = applyNames(targets.map(n => ({ n, name: n.name.replace(/ {2,}/g, ' ').trim() })), 'スペース整理');
    toast(k ? `${k} 個の名前のスペースを整理しました${sel.length ? '' : '（全レイヤー対象）'}` : '整理が必要なスペースは見つかりませんでした');
  }

  // 同名レイヤーに連番を付けて区別する（選択なしなら同名レイヤーすべて）
  function nmDedupe() {
    const sel = selectedNodes();
    const pool = (sel.length ? sel : state.nodes.filter(n => n.issues.has('dup')));
    const used = new Set(state.nodes.map(n => n.name.trim()));
    const byName = new Map();
    for (const n of pool) {
      const key = n.name.trim();
      if (!key) continue;
      if (!byName.has(key)) byName.set(key, []);
      byName.get(key).push(n);
    }
    const changes = [];
    for (const [name, arr] of byName) {
      if (arr.length < 2) continue;
      let i = 0;
      for (const n of arr) {
        let cand;
        do cand = name + SEP + (++i); while (used.has(cand));
        used.add(cand);
        changes.push({ n, name: cand });
      }
    }
    const k = applyNames(changes, '同名に連番');
    toast(k ? `${k} 個の同名レイヤーに連番を付けました` : '連番を付ける同名レイヤーはありません');
  }

  function nmReplace() {
    const find = $('#nm-find').value;
    const rep = $('#nm-rep').value;
    if (!find) { toast('置換前の文字を入力してください', 'error'); return; }
    const sel = selectedNodes();
    if (!sel.length) { toast('レイヤーまたはフォルダーを選択してください', 'error'); return; }
    const targets = $('#nm-children').checked ? [...new Set(descendants(sel))] : sel;
    let skipped = 0;
    const changes = [];
    for (const n of targets) {
      if (!n.name.includes(find)) continue;
      const name = n.name.split(find).join(rep);
      if (!name.trim()) { skipped++; continue; } // 名前が空になるものは飛ばす
      changes.push({ n, name });
    }
    const k = applyNames(changes, '名前の置換');
    toast((k ? `${k} 個の名前を置換しました` : `「${find}」を含む名前は見つかりませんでした`) + (skipped ? `（空になる ${skipped} 個はスキップ）` : ''));
  }

  function renderNamer() {
    const sel = selectedNodes();
    $('#nm-count').textContent = sel.length ? `${sel.length} 件選択中` : '未選択';
    renderHistory();
  }

  $('#nm-auto').addEventListener('click', nmAutoNumber);
  $$('[data-stamp]').forEach(b => b.addEventListener('click', () => nmStamp(b.dataset.stamp)));
  $('#nm-space').addEventListener('click', nmCollapseSpaces);
  $('#nm-dedupe').addEventListener('click', nmDedupe);
  $('#nm-replace').addEventListener('click', nmReplace);
  $('#nm-undo').addEventListener('click', () => undo());


  /* ================= 単語帳 ================= */
  // 初期の単語は、実際の Live2D 用 PSD（パーツ 部位 修飾 番号 L/R の順で命名）でよく使われていた単語から作成
  const DEFAULT_WORDBANK = [
    { name: '描き分け', words: ['線画', '塗り', '影', '落ち影', 'ハイライト', 'ベース', '皺', '柄', '模様', '線', '裏地', '縁', 'キラキラ', 'マスク', 'ガイド'] },
    { name: '位置', words: ['前', '後ろ', '上', '中', '下', '横', '奥', '長', '短'] },
    { name: '髪', words: ['前髪', '後ろ髪', 'サイドカール', 'インテーク', 'アホ毛', 'くせ毛', '三つ編み'] },
    { name: '顔', words: ['顔', '目', '白目', '瞳', '瞳孔', 'まつ毛', '上まつ毛', '中まつ毛', '下まつ毛', '横まつ毛', '二重', 'アイシャドウ', '眉', '鼻', 'ほっぺ', '口', '口内', '上唇', '下唇', '上歯', '下歯', '牙', '舌'] },
    { name: '表情・差分', words: ['差分', '通常', '笑顔', '照れ', 'おこ', 'うるうる', '青ざめ', 'ハート目', 'しいたけ目', '丸目', 'グルグル目', '閉じ口', 'あ', 'い', 'う', 'え', 'お'] },
    { name: '体', words: ['身体', '首', '鎖骨', '胴体', '腕', '手', '太もも', 'ふくらはぎ', '膝', '足', 'おへそ', '素肌', '関節', '尻尾', '猫耳'] },
    { name: '服', words: ['アウター', 'シャツ', 'ベスト', 'ニット', 'キャミ', 'スカート', '襟', '胴', 'ポッケ', 'ボタン', 'ネクタイ', '紐', '靴', '靴下'] },
    { name: '装飾・小物', words: ['装飾', 'リボン', '腰リボン', 'ガーターリボン', 'フリル', '宝石', '真珠', 'アクセ', '帽子', '鞄', '鈴', '首輪'] },
  ];
  let wbEdit = false;
  function loadWordbank() {
    try {
      const v = JSON.parse(localStorage.getItem('ll-wordbank') || 'null');
      if (Array.isArray(v) && v.every(c => c && typeof c.name === 'string' && Array.isArray(c.words))) return v;
    } catch (e) { /* 初期値を使う */ }
    return JSON.parse(JSON.stringify(DEFAULT_WORDBANK));
  }
  function saveWordbank(bank) {
    try { localStorage.setItem('ll-wordbank', JSON.stringify(bank)); } catch (e) { toast('単語帳を保存できませんでした', 'error'); }
  }
  const isTailToken = t => /^(\d+|[LR])$/.test(t);
  // どちらか一方しか付かない単語（付け直すと入れ替わる）
  const RIVAL_WORDS = [['線画', '塗り'], ['前', '後ろ'], ['長', '短']];

  // 名前に単語を足す。未命名なら単語で置き換え、同じ単語が既にあれば足さない
  function addWordToName(name, word, beforeTail) {
    if (isUnnamed(name)) return word;
    const tokens = name.trim().split(/ +/);
    if (tokens.includes(word)) return name;
    const rivals = RIVAL_WORDS.find(g => g.includes(word));
    const r = rivals ? tokens.findIndex(t => rivals.includes(t)) : -1;
    if (r >= 0) { tokens[r] = word; return tokens.join(SEP); }
    let i = tokens.length;
    if (beforeTail) while (i > 0 && isTailToken(tokens[i - 1])) i--;
    if (i === 0) i = tokens.length; // 「1」「L」だけの名前は末尾に
    tokens.splice(i, 0, word);
    return tokens.join(SEP);
  }

  function wbApply(word) {
    const sel = selectedNodes();
    if (!sel.length) { toast('単語を付けるレイヤーを選択してください', 'error'); return; }
    const before = $('#wb-before-tail').checked;
    const k = applyNames(sel.map(n => ({ n, name: addWordToName(n.name, word, before) })), `単語「${word}」`);
    toast(k ? `${k} 個に「${word}」を追加しました` : `「${word}」は既に入っています`);
  }

  function renderWordbank() {
    const bank = loadWordbank();
    const q = $('#wb-filter').value.trim();
    const box = $('#wb-list');
    box.innerHTML = '';
    bank.forEach((cat, ci) => {
      const words = q ? cat.words.filter(w => w.includes(q)) : cat.words;
      if (!words.length && !wbEdit) return;
      const head = h('div', { class: 'wb-cat' }, h('span', { text: cat.name }), h('span', { class: 'wb-count', text: cat.words.length }));
      if (wbEdit) head.append(h('button', { class: 'wb-x', title: 'このグループを削除', 'aria-label': `${cat.name}を削除`, text: '×', onclick: () => {
        if (cat.words.length && !confirm(`「${cat.name}」の単語 ${cat.words.length} 個をまとめて削除しますか？`)) return;
        bank.splice(ci, 1); saveWordbank(bank); renderWordbank();
      } }));
      const chips = h('div', { class: 'wb-chips' });
      for (const w of words) {
        chips.append(h('button', {
          class: 'wb-chip' + (wbEdit ? ' editing' : ''), text: wbEdit ? `${w} ×` : w,
          title: wbEdit ? `「${w}」を削除` : `選択中のレイヤー名に「${w}」を追加`,
          onclick: () => {
            if (!wbEdit) return wbApply(w);
            cat.words = cat.words.filter(x => x !== w); saveWordbank(bank); renderWordbank();
          },
        }));
      }
      if (wbEdit) {
        const input = h('input', { class: 'wb-add', type: 'text', placeholder: '＋ 単語を追加' });
        input.addEventListener('keydown', e => {
          if (e.key !== 'Enter' || e.isComposing) return;
          const add = input.value.split(/[ ,、　]+/).map(s => s.trim()).filter(s => s && !cat.words.includes(s));
          if (!add.length) return;
          cat.words.push(...add); saveWordbank(bank); renderWordbank();
          const again = $$('.wb-add', box)[ci]; if (again) again.focus();
        });
        chips.append(input);
      }
      box.append(head, chips);
    });
    if (wbEdit) {
      const input = h('input', { class: 'wb-add wb-add-cat', type: 'text', placeholder: '＋ 新しいグループ名' });
      input.addEventListener('keydown', e => {
        if (e.key !== 'Enter' || e.isComposing || !input.value.trim()) return;
        bank.push({ name: input.value.trim(), words: [] }); saveWordbank(bank); renderWordbank();
      });
      box.append(input);
    }
    if (!box.childNodes.length) box.append(h('p', { class: 'muted small', text: q ? `「${q}」を含む単語はありません` : '単語がありません' }));
    $('#wb-edit-tools').classList.toggle('hidden', !wbEdit);
  }

  // 開いているファイルのレイヤー名から、よく使われている単語（3回以上）を取り込む
  function wbImport() {
    if (!state.nodes.length) { toast('ファイルを開いてから取り込んでください', 'error'); return; }
    const bank = loadWordbank();
    const known = new Set(bank.flatMap(c => c.words));
    const count = new Map();
    for (const n of state.nodes) for (const t of n.name.trim().split(/ +/)) {
      if (!t || isTailToken(t) || isUnnamed(t) || known.has(t)) continue;
      count.set(t, (count.get(t) || 0) + 1);
    }
    const words = [...count].filter(([, c]) => c >= 3).sort((a, b) => b[1] - a[1]).map(([w]) => w);
    if (!words.length) { toast('新しく取り込める単語はありませんでした'); return; }
    let cat = bank.find(c => c.name === 'このファイル');
    if (!cat) bank.push(cat = { name: 'このファイル', words: [] });
    cat.words.push(...words);
    saveWordbank(bank);
    renderWordbank();
    toast(`${words.length} 個の単語を「このファイル」に追加しました`);
  }

  $('#wb-filter').addEventListener('input', renderWordbank);
  $('#wb-edit').addEventListener('click', e => {
    wbEdit = !wbEdit;
    e.currentTarget.setAttribute('aria-pressed', String(wbEdit));
    e.currentTarget.textContent = wbEdit ? '完了' : '編集';
    renderWordbank();
  });
  $('#wb-import').addEventListener('click', wbImport);
  $('#wb-reset').addEventListener('click', () => {
    if (!confirm('単語帳を初期設定に戻しますか？（追加した単語は消えます）')) return;
    try { localStorage.removeItem('ll-wordbank'); } catch (e) { /* noop */ }
    renderWordbank();
  });
  try { $('#wb-before-tail').checked = localStorage.getItem('ll-wb-before-tail') !== '0'; } catch (e) { /* 既定はオン */ }
  $('#wb-before-tail').addEventListener('change', e => {
    try { localStorage.setItem('ll-wb-before-tail', e.target.checked ? '1' : '0'); } catch (err) { /* noop */ }
  });
  // 旧「自分で追加したスタンプ」を単語帳の「マイ単語」へ移す（1回だけ）
  try {
    const old = JSON.parse(localStorage.getItem('ll-stamps') || '[]');
    if (Array.isArray(old) && old.length) {
      const bank = loadWordbank();
      let cat = bank.find(c => c.name === 'マイ単語');
      if (!cat) bank.unshift(cat = { name: 'マイ単語', words: [] });
      for (const w of old) if (typeof w === 'string' && w && !cat.words.includes(w)) cat.words.push(w);
      saveWordbank(bank);
    }
    localStorage.removeItem('ll-stamps');
  } catch (e) { /* noop */ }
  renderWordbank();

  /* ================= プレビュー ================= */
  const PREVIEW_MAX = 1200;
  let compositeGen = 0;

  // 大きいPSD（6000px超など）でもメモリを使い切らないよう、プレビュー解像度で保持する
  async function buildComposite() {
    const gen = ++compositeGen;
    const psd = state.psd;
    state.composite = null;
    state.compositeIsFallback = false;
    state.zoomCanvas = null;
    try {
      const d = state.source === 'psd' && !layersChanged() && agPsd.getCompositeImageData(psd);
      if (d && d.width && !isUniform(d)) state.composite = scaleToCanvas(imageDataToCanvas(d), PREVIEW_MAX);
    } catch (e) { console.warn('composite', e); }
    if (!state.composite) {
      state.compositeIsFallback = true;
      ui.previewNote.textContent = 'プレビューを生成中…';
      try {
        const out = await renderComposite(psd, PREVIEW_MAX, () => gen !== compositeGen);
        if (gen !== compositeGen) return;
        state.composite = out;
      } catch (e) {
        if (gen !== compositeGen) return;
        console.warn('composite render', e);
      }
    }
    drawPreview();
  }

  // 「互換性を優先」オフで保存されたPSDは統合画像が単色（白/透明）になる
  function isUniform(img) {
    const d = img.data, step = 64;
    const first = [d[0], d[1], d[2], d[3]];
    for (let y = 0; y < img.height; y += Math.max(1, Math.floor(img.height / step))) {
      for (let x = 0; x < img.width; x += Math.max(1, Math.floor(img.width / step))) {
        const i = (y * img.width + x) * 4;
        if (d[i] !== first[0] || d[i + 1] !== first[1] || d[i + 2] !== first[2] || d[i + 3] !== first[3]) return false;
      }
    }
    return true;
  }

  // マスク適用後のレイヤーは rawData ではなく imageData を持つ
  function layerPixels(l) {
    if (l.imageData) return l.imageData;
    try { return agPsd.getLayerImageData(l); } catch (e) { return null; }
  }
  function maskPixels(l) {
    if (l.mask && l.mask.imageData) return l.mask.imageData;
    try { return agPsd.getLayerMaskImageData(l); } catch (e) { return null; }
  }

  // 各レイヤーを重ねて統合画像を作る（ブレンド・不透明度・クリッピング・マスク対応、レイヤー効果は省略）
  // 長辺 maxSide に縮小して描く。Infinity なら原寸（書き出し用）
  async function renderComposite(psd, maxSide, cancelled = () => false) {
    const s = Math.min(1, maxSide / Math.max(psd.width, psd.height));
    const mk = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, w); c.height = Math.max(1, h); return c; };
    let last = performance.now();
    const breathe = async () => {
      if (performance.now() - last < 30) return;
      await new Promise(r => setTimeout(r, 0));
      last = performance.now();
      if (cancelled()) throw new Error('cancelled');
    };

    // フォルダの描画範囲（子の外接矩形、キャンバス内に制限）
    const boundsMemo = new Map();
    const contentBounds = l => {
      if (boundsMemo.has(l)) return boundsMemo.get(l);
      let b = null;
      if (l.children) {
        for (const c of l.children) {
          const cb = contentBounds(c);
          if (cb) b = b ? { left: Math.min(b.left, cb.left), top: Math.min(b.top, cb.top), right: Math.max(b.right, cb.right), bottom: Math.max(b.bottom, cb.bottom) } : { ...cb };
        }
        if (b) b = { left: Math.max(0, b.left), top: Math.max(0, b.top), right: Math.min(psd.width, b.right), bottom: Math.min(psd.height, b.bottom) };
        if (b && (b.right <= b.left || b.bottom <= b.top)) b = null;
      } else if (layerW(l) && layerH(l)) b = { left: l.left, top: l.top, right: l.right, bottom: l.bottom };
      boundsMemo.set(l, b);
      return b;
    };

    const applyMask = (l, r) => {
      const m = l.mask;
      if (!m || m.disabled) return;
      let md = null;
      md = maskPixels(l);
      const mc = mk(r.c.width, r.c.height);
      const mctx = mc.getContext('2d');
      if (m.defaultColor) { mctx.fillStyle = '#000'; mctx.fillRect(0, 0, mc.width, mc.height); }
      if (md && md.width && md.height) {
        const mx = m.left * s - r.x, my = m.top * s - r.y, mw = md.width * s, mh = md.height * s;
        mctx.clearRect(mx, my, mw, mh);
        mctx.drawImage(grayToAlpha(md), mx, my, mw, mh);
      }
      const ctx = r.c.getContext('2d');
      ctx.globalCompositeOperation = 'destination-in';
      ctx.drawImage(mc, 0, 0);
      ctx.globalCompositeOperation = 'source-over';
    };

    const renderLayer = async l => {
      let r;
      if (l.children) {
        const b = contentBounds(l);
        if (!b) return null;
        const x = Math.floor(b.left * s), y = Math.floor(b.top * s);
        const c = mk(Math.ceil(b.right * s) - x, Math.ceil(b.bottom * s) - y);
        await drawList(c.getContext('2d'), x, y, l.children);
        r = { c, x, y };
      } else {
        const d = layerPixels(l);
        if (!d || !d.width || !d.height) return null;
        const src = imageDataToCanvas(d);
        if (s === 1) r = { c: src, x: l.left, y: l.top };
        else {
          const x = Math.floor(l.left * s), y = Math.floor(l.top * s);
          const c = mk(Math.ceil(l.right * s) - x, Math.ceil(l.bottom * s) - y);
          c.getContext('2d').drawImage(src, l.left * s - x, l.top * s - y, d.width * s, d.height * s);
          r = { c, x, y };
        }
      }
      applyMask(l, r);
      return r;
    };

    const drawList = async (ctx, ox, oy, children) => {
      let base = null; // 直近のクリッピング土台（null = 無し / 'hidden' = 非表示）
      for (const l of children) { // 下→上
        const clipped = l.clipping && base;
        if (clipped && base === 'hidden') continue;
        if (l.hidden) { if (!clipped) base = 'hidden'; continue; }
        let r = await renderLayer(l);
        if (!r) { if (!clipped) base = 'hidden'; continue; }
        if (clipped) {
          const t = mk(base.c.width, base.c.height);
          const tctx = t.getContext('2d');
          tctx.drawImage(r.c, r.x - base.x, r.y - base.y);
          tctx.globalCompositeOperation = 'destination-in';
          tctx.drawImage(base.c, 0, 0);
          r = { c: t, x: base.x, y: base.y };
        } else base = r;
        ctx.save();
        ctx.globalAlpha = (l.opacity ?? 1) * (l.children ? 1 : (l.fillOpacity ?? 1));
        ctx.globalCompositeOperation = CANVAS_BLEND[l.blendMode] || 'source-over';
        ctx.drawImage(r.c, r.x - ox, r.y - oy);
        ctx.restore();
        await breathe();
      }
    };

    const out = mk(Math.round(psd.width * s), Math.round(psd.height * s));
    await drawList(out.getContext('2d'), 0, 0, psd.children || []);
    return out;
  }

  // グレースケールのマスク画像 → 明るさをアルファにしたキャンバス
  function grayToAlpha(md) {
    const max = md.data instanceof Float32Array ? 1 : md.data instanceof Uint16Array ? 65535 : 255;
    const out = new Uint8ClampedArray(md.width * md.height * 4);
    for (let i = 0, j = 3; i < md.data.length; i += 4, j += 4) out[j] = md.data[i] / max * 255;
    const c = document.createElement('canvas');
    c.width = md.width; c.height = md.height;
    c.getContext('2d').putImageData(new ImageData(out, md.width, md.height), 0, 0);
    return c;
  }

  function drawPreview() {
    if (!state.psd) return;
    const { width: W, height: H } = state.psd;
    const cv = ui.preview, ov = ui.overlay;
    const s = Math.min(1, PREVIEW_MAX / Math.max(W, H));
    const cw = Math.round(W * s), ch = Math.round(H * s);
    for (const c of [cv, ov]) { c.width = cw; c.height = ch; }
    const ctx = cv.getContext('2d');
    const octx = ov.getContext('2d');
    ctx.clearRect(0, 0, cw, ch);
    octx.clearRect(0, 0, cw, ch);
    const n = state.byId.get(state.selected);

    if (state.previewMode === 'solo' && n && !n.isGroup) {
      try {
        const d = layerPixels(n.layer);
        if (d && d.width) ctx.drawImage(imageDataToCanvas(d), (n.layer.left || 0) * s, (n.layer.top || 0) * s, d.width * s, d.height * s);
      } catch (e) { console.warn(e); }
    } else if (state.composite) {
      ctx.drawImage(state.composite, 0, 0, cw, ch);
    }

    if (n) {
      const b = boundsOf(n);
      if (b) {
        const x = b.left * s, y = b.top * s, w = (b.right - b.left) * s, hh = (b.bottom - b.top) * s;
        if (state.previewMode === 'all') {
          octx.fillStyle = 'rgba(10, 8, 30, .45)';
          octx.fillRect(0, 0, cw, ch);
          octx.clearRect(x, y, w, hh);
        }
        const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#7158ff';
        octx.strokeStyle = n.issues.has('bounds') ? '#ff3b5c' : accent;
        octx.lineWidth = 2;
        octx.setLineDash([6, 4]);
        octx.strokeRect(x + 1, y + 1, Math.max(0, w - 2), Math.max(0, hh - 2));
      }
    }
    // キャンバス枠
    octx.setLineDash([]);
    octx.strokeStyle = 'rgba(128,128,160,.6)';
    octx.lineWidth = 1;
    octx.strokeRect(0.5, 0.5, cw - 1, ch - 1);

    const notes = [];
    if (state.compositeIsFallback) notes.push(state.source === 'clip'
      ? '※CLIPファイルのため、各レイヤーから合成して表示しています（レイヤー効果は省略）。'
      : '※PSDの統合画像が空（単色）のため、各レイヤーから合成して表示しています（レイヤー効果は省略）。');
    if (n && n.isGroup) notes.push('フォルダ内のレイヤー範囲を枠で表示しています。');
    notes.push('クリックでその場所のレイヤーを選択 ／ ホイールで拡大 ／ ダブルクリックで大きく表示');
    ui.previewNote.textContent = notes.join(' ');
  }

  function boundsOf(n) {
    if (!n.isGroup) {
      const l = n.layer;
      return layerW(l) && layerH(l) ? { left: l.left, top: l.top, right: l.right, bottom: l.bottom } : null;
    }
    let b = null;
    const visit = c => {
      if (c.isGroup) return c.children.forEach(visit);
      const cb = boundsOf(c);
      if (!cb) return;
      b = b ? { left: Math.min(b.left, cb.left), top: Math.min(b.top, cb.top), right: Math.max(b.right, cb.right), bottom: Math.max(b.bottom, cb.bottom) } : cb;
    };
    n.children.forEach(visit);
    return b;
  }

  $$('[data-pv]').forEach(b => b.addEventListener('click', () => {
    $$('[data-pv]').forEach(x => x.classList.toggle('active', x === b));
    state.previewMode = b.dataset.pv;
    drawPreview();
  }));

  /* ================= 拡大ビューア ================= */
  const viewer = {
    el: $('#viewer'), stage: $('#viewer-stage'), wrap: $('#viewer-wrap'), canvas: $('#viewer-canvas'), sel: $('#viewer-sel'),
    z: 1, tx: 0, ty: 0,
    scale: 1,          // 表示画像px / ドキュメントpx
    offX: 0, offY: 0,  // 表示画像の原点（ドキュメント座標）
    token: 0, bg: 0,
  };
  const ZOOM_COMPOSITE_MAX = 12000; // 統合画像をそのまま使う場合の長辺上限（通常は原寸）
  const ZOOM_RENDER_MAX = 4096;     // レイヤーから合成する場合の長辺上限

  async function getZoomComposite() {
    if (state.zoomCanvas) return state.zoomCanvas;
    const psd = state.psd;
    if (!state.compositeIsFallback && !layersChanged()) {
      // 原寸の統合画像は大きい（数百MB）ので保持せず、開くたびに作る（1秒程度）
      try { const d = agPsd.getCompositeImageData(psd); if (d) return scaleToCanvas(imageDataToCanvas(d), ZOOM_COMPOSITE_MAX); } catch (e) { console.warn(e); }
    }
    const c = await renderComposite(psd, ZOOM_RENDER_MAX);
    if (psd === state.psd) state.zoomCanvas = c;
    return c;
  }

  async function openViewer() {
    if (!state.psd) return;
    const token = ++viewer.token;
    viewer.el.classList.remove('hidden');
    document.body.style.overflow = 'hidden';
    const n = state.byId.get(state.selected);
    const solo = state.previewMode === 'solo' && n && !n.isGroup;
    $('#viewer-title').textContent = solo ? (n.name || '(名称未設定)') : state.fileName;
    if (solo) {
      const d = layerPixels(n.layer);
      showViewerImage(d && d.width ? imageDataToCanvas(d) : null, 1, n.layer.left || 0, n.layer.top || 0, true);
      return;
    }
    // まずプレビュー画像ですぐ表示し、高解像度版ができたら差し替える
    showViewerImage(state.composite, state.composite ? state.composite.width / state.psd.width : 1, 0, 0, true);
    if (!state.zoomCanvas) $('#viewer-status').textContent = '高解像度で読み込み中…';
    try {
      const hi = await getZoomComposite();
      if (token === viewer.token && !viewer.el.classList.contains('hidden')) showViewerImage(hi, hi.width / state.psd.width, 0, 0, false);
    } catch (e) { console.warn(e); }
    if (token === viewer.token) $('#viewer-status').textContent = '';
  }

  function showViewerImage(src, scale, offX, offY, fit) {
    const cv = viewer.canvas;
    const prevScale = viewer.scale;
    cv.width = src ? src.width : 1;
    cv.height = src ? src.height : 1;
    if (src) cv.getContext('2d').drawImage(src, 0, 0);
    viewer.scale = scale; viewer.offX = offX; viewer.offY = offY;
    updateViewerSel();
    if (fit) fitViewer();
    else { viewer.z *= prevScale / scale; applyViewer(); } // 見た目の大きさを保ったまま解像度だけ差し替え
  }

  function fitViewer() {
    const r = viewer.stage.getBoundingClientRect();
    const cw = viewer.canvas.width, ch = viewer.canvas.height;
    viewer.z = Math.min(r.width / cw, r.height / ch) * 0.94;
    viewer.tx = (r.width - cw * viewer.z) / 2;
    viewer.ty = (r.height - ch * viewer.z) / 2;
    applyViewer();
  }
  function zoomViewerAt(z, cx, cy) {
    const r = viewer.stage.getBoundingClientRect();
    const fitZ = Math.min(r.width / viewer.canvas.width, r.height / viewer.canvas.height);
    z = Math.min(Math.max(z, fitZ * 0.25), 32 / viewer.scale);
    viewer.tx = cx - (cx - viewer.tx) * (z / viewer.z);
    viewer.ty = cy - (cy - viewer.ty) * (z / viewer.z);
    viewer.z = z;
    applyViewer();
  }
  function applyViewer() {
    viewer.wrap.style.transform = `translate(${viewer.tx}px, ${viewer.ty}px) scale(${viewer.z})`;
    viewer.canvas.style.imageRendering = viewer.z >= 2 ? 'pixelated' : 'auto';
    viewer.sel.style.borderWidth = 2 / viewer.z + 'px';
    $('#viewer-zoom').textContent = Math.round(viewer.z * viewer.scale * 100) + '%';
  }
  function closeViewer() {
    viewer.token++;
    viewer.el.classList.add('hidden');
    document.body.style.overflow = '';
    viewer.canvas.width = viewer.canvas.height = 1;
  }
  const stageCenter = () => { const r = viewer.stage.getBoundingClientRect(); return [r.width / 2, r.height / 2]; };

  /* プレビュー上でホイール → その場で拡大縮小 */
  const pvWrap = $('.preview-wrap');
  const pvBadge = h('button', { class: 'pv-zoom hidden', type: 'button', title: 'クリックで元の大きさに戻す' });
  pvWrap.append(pvBadge);
  const pv = { z: 1, x: 0, y: 0, drag: null, moved: false };
  function applyPv() {
    for (const c of [ui.preview, ui.overlay]) c.style.transform = pv.z === 1 ? '' : `translate(${pv.x}px, ${pv.y}px) scale(${pv.z})`;
    pvBadge.textContent = `${Math.round(pv.z * 100)}%  ✕`;
    pvBadge.classList.toggle('hidden', pv.z === 1);
    pvWrap.classList.toggle('zoomed', pv.z > 1);
  }
  function resetPv() { pv.z = 1; pv.x = pv.y = 0; applyPv(); }
  function clampPv() {
    // 画像が枠の外へ飛んでいかないように
    const c = ui.preview, W = pvWrap.clientWidth, H = pvWrap.clientHeight;
    const w = c.offsetWidth * pv.z, hh = c.offsetHeight * pv.z, ox = c.offsetLeft, oy = c.offsetTop;
    const fit = (t, o, size, box) => size <= box ? (box - size) / 2 - o : Math.min(-o, Math.max(box - size - o, t));
    pv.x = fit(pv.x, ox, w, W); pv.y = fit(pv.y, oy, hh, H);
  }
  pvWrap.addEventListener('wheel', e => {
    if (!state.psd) return;
    e.preventDefault();
    const r = pvWrap.getBoundingClientRect();
    const mx = e.clientX - r.left - ui.preview.offsetLeft, my = e.clientY - r.top - ui.preview.offsetTop;
    const z = Math.min(12, Math.max(1, pv.z * Math.exp(-e.deltaY * 0.0025)));
    pv.x = mx - (mx - pv.x) * (z / pv.z);
    pv.y = my - (my - pv.y) * (z / pv.z);
    pv.z = z;
    if (z === 1) pv.x = pv.y = 0; else clampPv();
    applyPv();
  }, { passive: false });
  pvWrap.addEventListener('pointerdown', e => {
    if (e.button !== 0 || e.target === pvBadge) return;
    pv.drag = { x: e.clientX, y: e.clientY, px: pv.x, py: pv.y };
    pv.moved = false;
  });
  pvWrap.addEventListener('pointermove', e => {
    if (!pv.drag || pv.z === 1) return;
    const dx = e.clientX - pv.drag.x, dy = e.clientY - pv.drag.y;
    if (!pv.moved && Math.hypot(dx, dy) < 4) return;
    if (!pv.moved) { pv.moved = true; pvWrap.setPointerCapture(e.pointerId); pvWrap.classList.add('grabbing'); }
    pv.x = pv.drag.px + dx; pv.y = pv.drag.py + dy;
    clampPv();
    applyPv();
  });
  const pvEnd = () => { pv.drag = null; pvWrap.classList.remove('grabbing'); };
  pvWrap.addEventListener('pointerup', pvEnd);
  pvWrap.addEventListener('pointercancel', pvEnd);
  pvWrap.addEventListener('click', e => {
    if (e.target === pvBadge) { resetPv(); return; }
    if (e.target.closest('#pv-expand')) { openViewer(); return; }
    if (pv.moved) { pv.moved = false; return; }
    if (!state.psd) return;
    const r = ui.preview.getBoundingClientRect();
    pickAt((e.clientX - r.left) / r.width * state.psd.width, (e.clientY - r.top) / r.height * state.psd.height);
  });
  pvWrap.addEventListener('dblclick', e => { if (!e.target.closest('#pv-expand') && e.target !== pvBadge) openViewer(); });
  window.addEventListener('resize', () => { if (pv.z > 1) { clampPv(); applyPv(); } });
  viewer.stage.addEventListener('wheel', e => {
    e.preventDefault();
    const r = viewer.stage.getBoundingClientRect();
    zoomViewerAt(viewer.z * Math.exp(-e.deltaY * 0.0015), e.clientX - r.left, e.clientY - r.top);
    if (eraser) moveBrush(e);
  }, { passive: false });
  let drag = null;
  viewer.stage.addEventListener('pointerdown', e => {
    if (eraser && e.button === 0 && !spaceDown) { startStroke(e); return; }
    drag = { x: e.clientX, y: e.clientY, tx: viewer.tx, ty: viewer.ty, x0: e.clientX, y0: e.clientY };
    viewer.stage.setPointerCapture(e.pointerId);
    viewer.stage.classList.add('grabbing');
  });
  viewer.stage.addEventListener('pointermove', e => {
    if (eraser) { moveBrush(e); if (eraser.stroking) { for (const ev of e.getCoalescedEvents ? e.getCoalescedEvents() : [e]) eraseTo(eraserPoint(ev)); return; } }
    if (!drag) return;
    viewer.tx = drag.tx + e.clientX - drag.x;
    viewer.ty = drag.ty + e.clientY - drag.y;
    applyViewer();
  });
  const endDrag = e => {
    // 動かさずに離したら、その場所のレイヤーを選択
    if (drag && !eraser && e && e.type === 'pointerup' && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 4 && state.psd) {
      const r = viewer.canvas.getBoundingClientRect();
      const n = pickAt(viewer.offX + (e.clientX - r.left) / r.width * viewer.canvas.width / viewer.scale,
        viewer.offY + (e.clientY - r.top) / r.height * viewer.canvas.height / viewer.scale);
      if (n) updateViewerSel();
    }
    drag = null; viewer.stage.classList.remove('grabbing'); if (eraser) eraser.stroking = false;
  };
  viewer.stage.addEventListener('pointerup', endDrag);
  viewer.stage.addEventListener('pointercancel', endDrag);
  viewer.stage.addEventListener('dblclick', e => {
    if (eraser) return;
    const r = viewer.stage.getBoundingClientRect();
    const one = 1 / viewer.scale;
    if (Math.abs(viewer.z - one) / one < 0.05) fitViewer();
    else zoomViewerAt(one, e.clientX - r.left, e.clientY - r.top);
  });
  const viewerAction = act => {
    if (act === 'in') zoomViewerAt(viewer.z * 1.5, ...stageCenter());
    else if (act === 'out') zoomViewerAt(viewer.z / 1.5, ...stageCenter());
    else if (act === 'fit') fitViewer();
    else if (act === 'one') zoomViewerAt(1 / viewer.scale, ...stageCenter());
    else if (act === 'bg') { viewer.bg = (viewer.bg + 1) % 3; viewer.stage.dataset.bg = ['checker', 'dark', 'light'][viewer.bg]; }
    else if (act === 'close') eraser ? cancelEraser() : closeViewer();
  };
  $$('[data-vz]').forEach(b => b.addEventListener('click', () => viewerAction(b.dataset.vz)));
  document.addEventListener('keydown', e => {
    if (viewer.el.classList.contains('hidden')) return;
    const act = { Escape: 'close', '+': 'in', ';': 'in', '-': 'out', '0': 'fit', '1': 'one' }[e.key];
    if (act) { e.preventDefault(); e.stopImmediatePropagation(); viewerAction(act); }
  }, true);
  window.addEventListener('resize', () => { if (!viewer.el.classList.contains('hidden')) fitViewer(); });

  /* ================= 消しゴム ================= */
  const VIEWER_HINT = 'ホイールで拡大・縮小 ／ ドラッグで移動 ／ ダブルクリックで等倍⇔全体';
  const ERASER_HINT = 'ドラッグで消す ／ 右ドラッグ・Space+ドラッグで移動 ／ ホイールで拡大 ／ [ ] でブラシサイズ ／ Ctrl+Z で1つ戻す ／ Enter で完了';
  let eraser = null; // { n, ctx, undo: ImageData[], stroking, last, dirty }
  let spaceDown = false;
  const erSize = $('#er-size');
  function canErase(n) {
    if (!n || n.isGroup || n.type !== 'pixel') return false;
    if ((state.psd.bitsPerChannel || 8) !== 8 || (state.psd.colorMode ?? 3) !== 3) return false;
    return layerW(n.layer) > 0 && layerH(n.layer) > 0;
  }
  function openEraser(n) {
    if (!canErase(n)) { toast('消しゴムは 8bit RGB の通常レイヤーで使えます', 'error'); return; }
    const d = layerPixels(n.layer);
    if (!d) { toast('このレイヤーのピクセルを読み込めませんでした', 'error'); return; }
    viewer.token++;
    viewer.el.classList.remove('hidden');
    viewer.el.classList.add('erasing');
    document.body.style.overflow = 'hidden';
    $('#viewer-title').textContent = `消しゴム：${n.name || '(名称未設定)'}`;
    $('#viewer-status').textContent = '';
    $('#viewer-hint').textContent = ERASER_HINT;
    $('#eraser-tools').classList.remove('hidden');
    showViewerImage(imageDataToCanvas(d), 1, n.layer.left || 0, n.layer.top || 0, true);
    viewer.sel.classList.add('hidden');
    eraser = { n, ctx: viewer.canvas.getContext('2d', { willReadFrequently: true }), undo: [], stroking: false, last: null, dirty: false };
    // 下絵（全体を薄く）
    const under = $('#viewer-under');
    if (state.composite) {
      under.width = state.composite.width; under.height = state.composite.height;
      under.getContext('2d').drawImage(state.composite, 0, 0);
      Object.assign(under.style, { left: -viewer.offX + 'px', top: -viewer.offY + 'px', width: state.psd.width + 'px', height: state.psd.height + 'px' });
    }
    under.classList.toggle('hidden', !state.composite || !$('#er-under').checked);
    updateEraserUi();
  }
  function updateEraserUi() {
    $('#er-size-num').textContent = erSize.value + 'px';
    $('#er-undo').disabled = !eraser || !eraser.undo.length;
  }
  function eraserPoint(e) {
    const r = viewer.stage.getBoundingClientRect();
    return [(e.clientX - r.left - viewer.tx) / viewer.z, (e.clientY - r.top - viewer.ty) / viewer.z];
  }
  function moveBrush(e) {
    const b = $('#viewer-brush');
    if (!eraser) { b.classList.add('hidden'); return; }
    const r = viewer.stage.getBoundingClientRect();
    const size = erSize.value * viewer.z;
    b.classList.remove('hidden');
    Object.assign(b.style, { width: size + 'px', height: size + 'px', left: e.clientX - r.left - size / 2 + 'px', top: e.clientY - r.top - size / 2 + 'px' });
  }
  function eraseTo(p) {
    const ctx = eraser.ctx;
    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';
    ctx.lineCap = ctx.lineJoin = 'round';
    ctx.lineWidth = +erSize.value;
    ctx.beginPath();
    const [x0, y0] = eraser.last || p;
    ctx.moveTo(x0, y0);
    ctx.lineTo(p[0] + (eraser.last ? 0 : 0.01), p[1]);
    ctx.stroke();
    ctx.restore();
    eraser.last = p;
  }
  function startStroke(e) {
    const c = viewer.canvas;
    eraser.undo.push(eraser.ctx.getImageData(0, 0, c.width, c.height));
    if (eraser.undo.length > 20) eraser.undo.shift();
    eraser.stroking = true;
    eraser.last = null;
    eraser.dirty = true;
    viewer.stage.setPointerCapture(e.pointerId);
    eraseTo(eraserPoint(e));
    updateEraserUi();
  }
  function eraserUndo() {
    if (!eraser || !eraser.undo.length) return;
    eraser.ctx.putImageData(eraser.undo.pop(), 0, 0);
    updateEraserUi();
  }
  function closeEraser() {
    eraser = null;
    viewer.el.classList.remove('erasing');
    $('#eraser-tools').classList.add('hidden');
    $('#viewer-under').classList.add('hidden');
    $('#viewer-brush').classList.add('hidden');
    $('#viewer-hint').textContent = VIEWER_HINT;
  }
  function cancelEraser() {
    if (eraser && eraser.undo.length && !confirm('消しゴムの変更を破棄しますか？')) return;
    closeEraser();
    closeViewer();
  }
  function finishEraser() {
    if (!eraser) return;
    const { n } = eraser;
    if (!eraser.undo.length) { closeEraser(); closeViewer(); return; }
    const l = n.layer, c = viewer.canvas;
    const img = eraser.ctx.getImageData(0, 0, c.width, c.height);
    // rawData を捨てる前に、マスクの画像を取り出して残す
    const prev = { rawData: l.rawData, imageData: l.imageData, maskImg: l.mask && l.mask.imageData };
    if (l.mask && !l.mask.imageData) { const md = maskPixels(l); if (md) l.mask.imageData = md; }
    const realMask = l.realMask;
    delete l.realMask; // 2つ目のマスク（ベクトル由来）は rawData なしでは保持できないため外す
    l.imageData = img;
    delete l.rawData;
    const maskAfter = l.mask && l.mask.imageData;
    thumbCache.delete(n.id); thumbCache.delete(n.id + 'm');
    closeEraser();
    closeViewer();
    const redoErase = () => {
      l.imageData = img; delete l.rawData; delete l.realMask;
      if (l.mask && maskAfter) l.mask.imageData = maskAfter;
      thumbCache.delete(n.id); thumbCache.delete(n.id + 'm');
    };
    commitEdit(`消しゴム「${n.name || '(名称未設定)'}」`, () => {
      if (prev.rawData) l.rawData = prev.rawData; else delete l.rawData;
      if (prev.imageData) l.imageData = prev.imageData; else delete l.imageData;
      if (l.mask) { if (prev.maskImg) l.mask.imageData = prev.maskImg; else delete l.mask.imageData; }
      if (realMask) l.realMask = realMask;
      thumbCache.delete(n.id); thumbCache.delete(n.id + 'm');
    }, redoErase);
    toast('消しゴムの変更を反映しました（Ctrl+Z で元に戻せます）');
  }
  erSize.addEventListener('input', updateEraserUi);
  $('#er-under').addEventListener('change', e => $('#viewer-under').classList.toggle('hidden', !e.target.checked || !state.composite));
  $('#er-undo').addEventListener('click', eraserUndo);
  $('#er-cancel').addEventListener('click', cancelEraser);
  $('#er-done').addEventListener('click', finishEraser);
  viewer.stage.addEventListener('contextmenu', e => { if (eraser) e.preventDefault(); });
  viewer.stage.addEventListener('pointerleave', () => $('#viewer-brush').classList.add('hidden'));
  document.addEventListener('keydown', e => {
    if (!eraser) return;
    if (e.key === ' ' && !/INPUT|BUTTON/.test(document.activeElement.tagName)) { spaceDown = true; viewer.stage.classList.add('pan'); e.preventDefault(); }
    else if (e.key === '[' || e.key === ']') { erSize.value = Math.max(1, Math.min(300, Math.round(+erSize.value * (e.key === ']' ? 1.2 : 1 / 1.2)) + (e.key === ']' ? 1 : -1))); updateEraserUi(); e.preventDefault(); }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { eraserUndo(); e.preventDefault(); e.stopImmediatePropagation(); }
    else if (e.key === 'Enter') { finishEraser(); e.preventDefault(); }
  }, true);
  document.addEventListener('keyup', e => { if (e.key === ' ') { spaceDown = false; viewer.stage.classList.remove('pan'); } });


  /* ================= 拡大画面の選択枠 ================= */
  function updateViewerSel() {
    const n = state.byId.get(state.selected);
    const b = n && state.previewMode === 'all' && !eraser && boundsOf(n);
    viewer.sel.classList.toggle('hidden', !b);
    if (b) Object.assign(viewer.sel.style, {
      left: (b.left - viewer.offX) * viewer.scale + 'px', top: (b.top - viewer.offY) * viewer.scale + 'px',
      width: (b.right - b.left) * viewer.scale + 'px', height: (b.bottom - b.top) * viewer.scale + 'px',
    });
    if (!viewer.el.classList.contains('hidden') && n && !eraser && state.previewMode === 'all') $('#viewer-status').textContent = `選択中：${n.name || '(名称未設定)'}`;
  }

  /* ================= クリックした場所のレイヤーを選ぶ ================= */
  const pickCache = new Map(); // layer -> { src, img }
  function pixelsForPick(l) {
    const src = l.imageData || l.rawData;
    const c = pickCache.get(l);
    if (c && c.src === src) return c.img;
    const img = layerPixels(l);
    pickCache.set(l, { src, img });
    if (pickCache.size > 60) pickCache.delete(pickCache.keys().next().value);
    return img;
  }
  function alphaAt(l, x, y) {
    if (x < (l.left || 0) || y < (l.top || 0) || x >= (l.right || 0) || y >= (l.bottom || 0)) return 0;
    const d = pixelsForPick(l);
    if (!d || !d.width) return 0;
    let a = d.data[((y - (l.top || 0)) * d.width + (x - (l.left || 0))) * 4 + 3] / 255;
    if (d.data instanceof Uint16Array) a = a * 255 / 65535;
    const m = l.mask;
    if (m && !m.disabled) {
      const md = maskPixels(l);
      const mw = (m.right || 0) - (m.left || 0), mx = x - (m.left || 0), my = y - (m.top || 0);
      const v = md && mx >= 0 && my >= 0 && mx < mw && my < (m.bottom || 0) - (m.top || 0) ? md.data[(my * mw + mx) * 4] / 255 : (m.defaultColor ?? 255) / 255;
      a *= v;
    }
    return a * (l.opacity ?? 1);
  }
  function pickAt(x, y) {
    x = Math.floor(x); y = Math.floor(y);
    if (x < 0 || y < 0 || x >= state.psd.width || y >= state.psd.height) return null;
    for (const n of state.nodes) { // 上のレイヤーから順に
      if (n.isGroup || n.type === 'adjust' || isEffectivelyHidden(n)) continue;
      let a = alphaAt(n.layer, x, y);
      if (a > 0.1 && n.clipBase) a *= alphaAt(n.clipBase.layer, x, y) > 0.05 ? 1 : 0; // クリッピングは土台の範囲だけ
      if (a > 0.1) { revealAndSelect(n); return n; }
    }
    toast('その場所に表示中のレイヤーはありません');
    return null;
  }

  /* ================= 問題のあるレイヤーを順番に回る ================= */
  const fix = { active: false };
  const fixList = () => state.nodes.filter(n => [...n.issues].some(k => CHECK[k].level !== 'info'));
  function fixGo(dir) {
    const list = fixList();
    if (!list.length) { renderFixBar(); toast('直すところはありません 🎉'); return; }
    const order = state.nodes;
    const curIdx = state.selected ? order.findIndex(n => n.id === state.selected) : -1;
    let next;
    if (dir > 0) next = list.find(n => order.indexOf(n) > curIdx) || list[0];
    else next = [...list].reverse().find(n => order.indexOf(n) < curIdx) || list[list.length - 1];
    revealAndSelect(next);
    renderFixBar();
  }
  function renderFixBar() {
    const bar = $('#fix-bar');
    if (!bar) return;
    bar.classList.toggle('hidden', !fix.active);
    if (!fix.active || !state.psd) return;
    const list = fixList();
    const n = state.byId.get(state.selected);
    const i = n ? list.indexOf(n) : -1;
    const issues = n ? [...n.issues].filter(k => CHECK[k].level !== 'info').map(k => CHECK[k].label) : [];
    bar.innerHTML = '';
    bar.append(
      h('span', { class: 'fix-count', text: list.length ? `${i >= 0 ? i + 1 : '–'} / ${list.length}` : '0 件' }),
      h('span', { class: 'fix-text' },
        list.length ? (n && i >= 0 ? h('b', { text: n.name || '(名称未設定)' }) : '次へ で問題のあるレイヤーへ移動します')
          : h('b', { text: '直すところはありません 🎉' }),
        issues.length && i >= 0 ? h('span', { class: 'fix-issues', text: issues.join('・') }) : null,
        n && i < 0 && list.length ? h('span', { class: 'fix-ok', text: '✓ このレイヤーは問題なし' }) : null),
      h('button', { class: 'btn btn-sm', text: '◀ 前', title: 'Shift+N', disabled: !list.length, onclick: () => fixGo(-1) }),
      h('button', { class: 'btn btn-sm btn-primary', text: '次へ ▶', title: 'N', disabled: !list.length, onclick: () => fixGo(1) }),
      h('button', { class: 'btn btn-sm btn-ghost', text: '終了', onclick: () => { fix.active = false; renderFixBar(); } }));
  }
  $('#fix-start').addEventListener('click', () => {
    fix.active = true;
    if (state.filter || state.search) { state.filter = null; state.search = ''; ui.search.value = ''; renderChecks(); renderTree(); }
    switchTab('tree');
    fixGo(1);
  });
  document.addEventListener('keydown', e => {
    if (!fix.active || e.ctrlKey || e.metaKey || e.altKey || e.key.toLowerCase() !== 'n' || !canEditTree()) return;
    e.preventDefault();
    fixGo(e.shiftKey ? -1 : 1);
  });

  /* ================= 自動保存と復元（IndexedDB） ================= */
  const idb = (() => {
    let dbp = null;
    const open = () => dbp || (dbp = new Promise((res, rej) => {
      const r = indexedDB.open('layer-lens', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('autosave');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    }));
    const run = async (mode, fn) => {
      const db = await open();
      return new Promise((res, rej) => {
        const t = db.transaction('autosave', mode);
        const req = fn(t.objectStore('autosave'));
        t.oncomplete = () => res(req && req.result);
        t.onerror = () => rej(t.error);
        t.onabort = () => rej(t.error);
      });
    };
    return { get: k => run('readonly', st => st.get(k)), put: (k, v) => run('readwrite', st => st.put(v, k)), del: k => run('readwrite', st => st.delete(k)) };
  })();
  const AUTOSAVE_MAX = 400 * 1024 * 1024; // これより大きいファイルは自動保存しない（書き出しに時間がかかるため）
  let autosaveTimer = 0, autosaveBusy = false;
  // パス = ルートからの children の位置（例 "3/0/5"）
  function layerPaths() {
    const map = new Map();
    const walk = (arr, pre) => arr.forEach((l, i) => { const p = pre + i; map.set(l, p); if (l.children) walk(l.children, p + '/'); });
    walk(state.psd.children || [], '');
    return map;
  }
  function layersByPath() { return new Map([...layerPaths()].map(([l, p]) => [p, l])); }
  function scheduleAutosave() {
    clearTimeout(autosaveTimer);
    if (!state.psd) return;
    if (!changeCount()) {
      if (state.autosaved) clearAutosave();
      return;
    }
    hideRestoreBar();
    autosaveTimer = setTimeout(doAutosave, 2500);
  }
  async function doAutosave() {
    if (autosaveBusy || !state.psd || !changeCount()) return;
    if (state.fileSize > AUTOSAVE_MAX) { $('#autosave-note').textContent = '※大きいファイルのため自動保存は無効'; return; }
    if (!viewer.el.classList.contains('hidden') && eraser) { autosaveTimer = setTimeout(doAutosave, 3000); return; }
    autosaveBusy = true;
    try {
      const psd = state.psd;
      const paths = layerPaths();
      const pending = [...state.pending].filter(([id]) => state.byId.has(id)).map(([id, op]) => [paths.get(state.byId.get(id).layer), op]);
      const notes = [...state.clipNotes].map(([l, m]) => [paths.get(l), m]).filter(x => x[0] != null);
      const buf = agPsd.writePsd(psd, { generateThumbnail: false });
      if (psd !== state.psd) return; // 書き出し中に別のファイルが開かれた
      await idb.put('current', {
        key: state.origKey, name: state.fileName, origSize: state.fileSize, source: state.source,
        savedAt: Date.now(), changes: changeCount(), pending, notes, buf,
      });
      state.autosaved = true;
      const t = new Date();
      $('#autosave-note').textContent = `✓ 自動保存 ${t.getHours()}:${String(t.getMinutes()).padStart(2, '0')}`;
    } catch (e) {
      console.warn('autosave', e);
      $('#autosave-note').textContent = '※自動保存できませんでした（ブラウザの容量不足の可能性）';
    } finally { autosaveBusy = false; }
  }
  function clearAutosave() {
    clearTimeout(autosaveTimer);
    state.autosaved = false;
    $('#autosave-note').textContent = '';
    idb.del('current').catch(() => {});
  }
  function hideRestoreBar() { $('#restore-bar').classList.add('hidden'); }
  let restoreRec = null;
  async function checkAutosave() {
    $('#autosave-note').textContent = '';
    try {
      const rec = await idb.get('current');
      if (!rec || rec.key !== state.origKey || changeCount()) return;
      restoreRec = rec;
      const d = new Date(rec.savedAt);
      $('#restore-text').textContent = `このファイルの前回の作業が残っています（${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}・変更 ${rec.changes} 件）`;
      $('#restore-bar').classList.remove('hidden');
    } catch (e) { console.warn('autosave read', e); }
  }
  $('#restore-yes').addEventListener('click', () => {
    const rec = restoreRec;
    hideRestoreBar();
    if (!rec) return;
    ui.loadingText.textContent = '前回の作業を復元中…';
    loadBuffer(rec.buf, rec.name, rec.origSize, rec).catch(err => { console.error(err); toast('復元できませんでした', 'error'); showView('dash'); });
  });
  $('#restore-no').addEventListener('click', () => {
    if (!confirm('前回の作業を破棄しますか？（元に戻せません）')) return;
    hideRestoreBar();
    restoreRec = null;
    clearAutosave();
  });

  /* ================= 前のバージョンとの比較 ================= */
  // 階層を「親のパス + 名前 + 何個目か」のキーで平らにする
  function flattenForCompare(children) {
    const out = [];
    // pkey は同名フォルダを区別するため「何個目か」まで含めた親のキー
    const walk = (arr, pkey, ppath) => {
      const seen = new Map();
      for (const l of arr.slice().reverse()) { // 上から順
        const name = l.name || '';
        const occ = (seen.get(name) || 0) + 1;
        seen.set(name, occ);
        const key = pkey + '\u0001' + name + '\u0000' + occ;
        const path = ppath ? ppath + ' / ' + name : name;
        out.push({ key, pkey, name, parent: ppath, path, layer: l, isGroup: !!l.children, hidden: !!l.hidden,
          b: l.children ? null : [l.left || 0, l.top || 0, l.right || 0, l.bottom || 0], count: l.children ? l.children.length : 0 });
        if (l.children) walk(l.children, key, path);
      }
    };
    walk(children || [], '', '');
    return out;
  }
  const sameBounds = (a, b) => a && b && a.every((v, i) => v === b[i]) && a[2] > a[0];
  function compareTrees(oldList, newList) {
    const res = { added: [], removed: [], renamed: [], moved: [], resized: [], visibility: [] };
    const oldByKey = new Map(oldList.map(o => [o.key, o]));
    const newKeys = new Set(newList.map(e => e.key));
    const used = new Set();
    const alias = new Map(); // 新しい側のキー -> 対応する古い側のキー（名前変更・移動したフォルダの中身を正しく対応させる）
    const tail = e => e.key.slice(e.pkey.length);
    // 名前変更・移動の候補にするのは「新しい側に同じキーが無い」古いレイヤーだけ
    const free = o => !used.has(o) && !newKeys.has(o.key);
    const similar = (o, e) => o.isGroup === e.isGroup && (e.isGroup ? o.count === e.count && o.count > 0 : sameBounds(o.b, e.b));
    for (const e of newList) { // 上から順（親が先）
      const opk = alias.get(e.pkey) ?? e.pkey;
      let o = oldByKey.get(opk + tail(e));
      if (o && !used.has(o)) {
        if (!e.isGroup && !sameBounds(o.b, e.b) && (o.b[2] > o.b[0] || e.b[2] > e.b[0])) res.resized.push({ o, e });
        if (o.hidden !== e.hidden) res.visibility.push({ o, e });
      } else if ((o = oldList.find(x => free(x) && x.pkey === opk && similar(x, e)))) {
        res.renamed.push({ o, e });
      } else if ((o = oldList.find(x => free(x) && x.name === e.name && e.name !== '' && similar(x, e)))) {
        res.moved.push({ o, e });
      } else { res.added.push(e); continue; }
      used.add(o);
      if (o.key !== e.key) alias.set(e.key, o.key);
    }
    res.removed = oldList.filter(o => !used.has(o));
    return res;
  }
  let compareData = null; // { name, list }
  async function loadCompareFile(file) {
    const box = $('#compare-result');
    box.innerHTML = '';
    box.append(h('p', { class: 'muted small', text: `「${file.name}」を読み込み中…` }));
    try {
      const buf = await file.arrayBuffer();
      let psd;
      if (/\.clip$/i.test(file.name)) {
        psd = (await ClipReader.read(buf, (d, t) => { box.firstChild.textContent = `CLIPファイルを読み込み中… ${d} / ${t}`; })).psd;
      } else {
        psd = agPsd.readPsd(buf, { skipLayerImageData: true, skipCompositeImageData: true, skipThumbnail: true, throwForMissingFeatures: false, logMissingFeatures: false });
      }
      compareData = { name: file.name, list: flattenForCompare(psd.children) };
      renderCompare();
    } catch (e) {
      console.error(e);
      box.innerHTML = '';
      box.append(h('p', { class: 'muted small', text: '読み込めませんでした：' + (e && e.message ? e.message : e) }));
    }
  }
  function renderCompare() {
    const box = $('#compare-result');
    if (!compareData || !state.psd) return;
    box.innerHTML = '';
    const res = compareTrees(compareData.list, flattenForCompare(state.psd.children));
    const nodeOf = l => state.byId.get(idOf(l));
    const sections = [
      ['added', '追加されたレイヤー', 'c-ok', x => x.path, x => x.layer],
      ['removed', '削除されたレイヤー', 'c-err', x => x.path, null],
      ['renamed', '名前が変わったレイヤー', 'c-warn', x => `${x.o.name || '(名称未設定)'} → ${x.e.name || '(名称未設定)'}`, x => x.e.layer, x => x.e.parent],
      ['moved', '別のフォルダへ移動', 'c-clip', x => `${x.e.name}：${x.o.parent || '(ルート)'} → ${x.e.parent || '(ルート)'}`, x => x.e.layer],
      ['resized', '位置・大きさが変わった', 'c-mask', x => x.e.path, x => x.e.layer],
      ['visibility', '表示／非表示が変わった', 'c-muted', x => `${x.e.path}（${x.e.hidden ? '非表示に' : '表示に'}）`, x => x.e.layer],
    ];
    const total = sections.reduce((a, [k]) => a + res[k].length, 0);
    box.append(h('div', { class: 'cmp-head' },
      h('span', {}, h('b', { text: compareData.name }), ' → 今のファイル'),
      h('span', { class: 'muted small', text: total ? `違い ${total} 件` : '' }),
      h('button', { class: 'btn btn-sm', text: '結果をコピー', onclick: () => copy(compareText(res, sections), '比較結果をコピーしました') }),
      h('button', { class: 'btn btn-sm btn-ghost', text: 'もう一度比較', title: '今の状態（編集後）でもう一度比べます', onclick: renderCompare })));
    if (!total) { box.append(h('div', { class: 'empty-state', text: 'レイヤー構成に違いはありません 🎉' })); return; }
    for (const [key, label, cls, text, layerOf, sub] of sections) {
      const items = res[key];
      if (!items.length) continue;
      const sec = h('details', { class: 'cmp-sec', open: true }, h('summary', {}, h('span', { class: 'badge ' + cls, text: items.length }), ' ' + label));
      for (const x of items) {
        const l = layerOf && layerOf(x);
        const n = l && nodeOf(l);
        sec.append(h('div', { class: 'cmp-item' + (n ? ' link' : ''), title: n ? 'クリックでこのレイヤーを選択' : '', onclick: n ? () => { switchTab('tree'); revealAndSelect(n); } : null },
          h('span', { text: text(x) }), sub && sub(x) ? h('span', { class: 'muted small', text: sub(x) }) : null));
      }
      box.append(sec);
    }
  }
  function compareText(res, sections) {
    const lines = [`比較：${compareData.name} → ${state.fileName}`];
    for (const [key, label, , text] of sections) {
      if (!res[key].length) continue;
      lines.push('', `■ ${label}（${res[key].length}）`, ...res[key].map(x => '・' + text(x)));
    }
    return lines.join('\n');
  }
  $('#compare-input').addEventListener('change', e => { const f = e.target.files[0]; e.target.value = ''; if (f) loadCompareFile(f); });
  /* ================= タブ ================= */
  function switchTab(name) {
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.tab === name));
    $$('.tab-panel').forEach(p => p.classList.toggle('hidden', p.id !== 'tab-' + name));
  }
  $$('.tab').forEach(t => t.addEventListener('click', () => switchTab(t.dataset.tab)));

  /* ================= マスク処理 & 書き出し ================= */
  function removeMask(layer) {
    delete layer.mask;
    delete layer.realMask;
    delete layer.vectorMask;
    if (layer.rawData) layer.rawData.channels = layer.rawData.channels.filter(c => c.id !== -2 && c.id !== -3);
  }

  function applyMask(layer) {
    const img = layerPixels(layer);
    const m = layer.mask;
    if (!img || !img.width || !m || m.disabled) { removeMask(layer); return; }
    const md = maskPixels(layer);
    const mw = Math.max(0, (m.right || 0) - (m.left || 0));
    const mh = Math.max(0, (m.bottom || 0) - (m.top || 0));
    const def = (m.defaultColor ?? 255) / 255;
    const density = m.userMaskDensity ?? 1;
    const lx = layer.left || 0, ly = layer.top || 0;
    const d = img.data;
    for (let y = 0; y < img.height; y++) {
      const my = ly + y - (m.top || 0);
      for (let x = 0; x < img.width; x++) {
        const i = (y * img.width + x) * 4;
        if (!d[i + 3]) continue;
        const mx = lx + x - (m.left || 0);
        let v = def;
        if (md && mx >= 0 && my >= 0 && mx < mw && my < mh) v = md.data[(my * mw + mx) * 4] / 255;
        v = 1 - density * (1 - v);
        d[i + 3] = Math.round(d[i + 3] * v);
      }
    }
    delete layer.rawData;
    layer.imageData = img;
    removeMask(layer);
  }

  ui.exportBtn.addEventListener('click', async () => {
    const isClip = state.source === 'clip';
    if (!isClip && !changeCount()) return;
    ui.exportBtn.disabled = true;
    ui.loadingText.textContent = isClip ? 'PSDに変換中…' : '修正版PSDを書き出し中…';
    showView('loading');
    await new Promise(r => setTimeout(r, 30));
    const psd = state.psd;
    const summary = { apply: 0, delete: 0, rename: liveCount(state.renames), vis: liveCount(state.visChanges), edits: state.edits };
    try {
      for (const [id, op] of state.pending) {
        const n = state.byId.get(id);
        if (!n) continue;
        if (op === 'apply' && canApplyMask(n)) { applyMask(n.layer); summary.apply++; }
        else { removeMask(n.layer); summary.delete++; }
      }
      // 統合画像（エクスプローラーのサムネイル等に使われる）を作り直す。
      // 元の統合画像のままだと、マスクを消した部分などが反映されない
      if (isClip || state.pending.size || layersChanged() || !psd.rawCompositeData) {
        ui.loadingText.textContent = '統合画像を作成中…';
        psd.canvas = await renderComposite(psd, Infinity);
        delete psd.imageData;
      } else if (!psd.imageData && !psd.canvas) {
        const comp = agPsd.getCompositeImageData(psd); // 名前変更だけなら元の統合画像をそのまま使う
        if (comp) psd.imageData = comp;
      }
      ui.loadingText.textContent = 'PSDを書き出し中…';
      await new Promise(r => setTimeout(r, 30));
      const out = agPsd.writePsd(psd, { generateThumbnail: true });
      delete psd.canvas;
      const name = isClip ? state.fileName.replace(/\.clip$/i, '') + '.psd' : state.fileName.replace(/\.psd$/i, '') + '_fixed.psd';
      download(new Blob([out], { type: 'image/vnd.adobe.photoshop' }), name);
      state.pending.clear();
      state.renames.clear();
      state.visChanges.clear();
      state.edits = 0;
      clearAutosave();
      const parts = [];
      if (summary.apply) parts.push(`マスク適用 ${summary.apply}`);
      if (summary.delete) parts.push(`マスク削除 ${summary.delete}`);
      if (summary.rename) parts.push(`名前変更 ${summary.rename}`);
      if (summary.vis) parts.push(`表示切り替え ${summary.vis}`);
      if (summary.edits) parts.push(`レイヤー編集 ${summary.edits}`);
      await loadBuffer(out, name, out.byteLength);
      toast(`保存しました：${name}${parts.length ? '（' + parts.join(' ／ ') + '）' : ''}`);
    } catch (err) {
      console.error(err);
      toast('書き出しに失敗しました：' + (err && err.message ? err.message : err), 'error');
      // 失敗時は元ファイルの状態が崩れている可能性があるため、再読み込みを促す
      showView('dash');
      renderPending();
    }
  });

  function download(blob, name) {
    const url = URL.createObjectURL(blob);
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  /* ================= コピー系 ================= */
  function copy(text, msg) {
    const done = () => toast(msg);
    if (navigator.clipboard && window.isSecureContext) navigator.clipboard.writeText(text).then(done, () => fallbackCopy(text, done));
    else fallbackCopy(text, done);
  }
  function fallbackCopy(text, done) {
    const ta = h('textarea', { style: 'position:fixed;opacity:0' });
    ta.value = text;
    document.body.append(ta);
    ta.select();
    try { document.execCommand('copy'); done(); } catch (e) { toast('コピーに失敗しました', 'error'); }
    ta.remove();
  }

  function treeText() {
    const lines = [];
    const walk = (list, depth) => list.forEach(n => {
      const marks = [];
      if (n.clipBase) marks.push('[クリップ]');
      if (hasMask(n.layer)) marks.push('[マスク]');
      if (n.layer.hidden) marks.push('[非表示]');
      lines.push(`${'　'.repeat(depth)}${n.isGroup ? '📁 ' : '・'}${n.name || '(名称未設定)'}${marks.length ? ' ' + marks.join('') : ''}`);
      if (n.isGroup) walk(n.children, depth + 1);
    });
    walk(state.roots, 0);
    return lines.join('\n');
  }

  function reportText() {
    const psd = state.psd;
    const out = [`# PSDチェックレポート：${state.fileName}`, '',
      `- キャンバス：${psd.width} × ${psd.height} px / ${psd.bitsPerChannel || 8}bit`,
      `- レイヤー ${state.nodes.filter(n => !n.isGroup).length} ／ フォルダ ${state.nodes.filter(n => n.isGroup).length}`, ''];
    for (const lv of ['err', 'warn']) {
      out.push(`## ${LEVELS[lv].label}`);
      let any = false;
      for (const c of CHECKS.filter(c => c.level === lv)) {
        const hits = state.nodes.filter(n => n.issues.has(c.key));
        if (!hits.length) continue;
        any = true;
        out.push(`### ${c.label}（${hits.length}件）`);
        hits.forEach(n => out.push(`- ${pathOf(n)}${n.notes[c.key] ? `（${[].concat(n.notes[c.key]).join('／')}）` : ''}`));
      }
      if (!any) out.push('なし');
      out.push('');
    }
    return out.join('\n');
  }

  $('#copy-tree-btn').addEventListener('click', () => copy(treeText(), '階層構造をコピーしました'));
  $('#copy-diff-btn').addEventListener('click', () => copy(diffText(), '差分情報をコピーしました'));
  $('#report-btn').addEventListener('click', () => copy(reportText(), 'チェックレポートをコピーしました（Markdown）'));

  /* ================= レイアウトのカスタマイズ（パネルの移動・折りたたみ・列幅） ================= */
  const LAYOUT_KEY = 'll-layout';
  const grid = $('.grid');
  const cols = { left: $('.col-left'), right: $('.col-right') };
  const LAYOUT_DEFAULT = { lw: 300, rw: 360, left: ['stats', 'score', 'checks'], right: ['preview', 'namer', 'detail'], collapsed: [] };
  function loadLayout() {
    try { return { ...LAYOUT_DEFAULT, ...JSON.parse(localStorage.getItem(LAYOUT_KEY) || '{}') }; } catch (e) { return { ...LAYOUT_DEFAULT }; }
  }
  function saveLayout() {
    const lay = {
      lw: parseInt(grid.style.getPropertyValue('--lw')) || LAYOUT_DEFAULT.lw,
      rw: parseInt(grid.style.getPropertyValue('--rw')) || LAYOUT_DEFAULT.rw,
      left: $$('[data-card]', cols.left).map(c => c.dataset.card),
      right: $$('[data-card]', cols.right).map(c => c.dataset.card),
      collapsed: $$('[data-card].collapsed').map(c => c.dataset.card),
    };
    try { localStorage.setItem(LAYOUT_KEY, JSON.stringify(lay)); } catch (e) { /* noop */ }
  }
  function applyLayout(lay) {
    grid.style.setProperty('--lw', lay.lw + 'px');
    grid.style.setProperty('--rw', lay.rw + 'px');
    const all = new Map($$('[data-card]').map(c => [c.dataset.card, c]));
    const placed = new Set();
    for (const side of ['left', 'right']) for (const id of lay[side] || []) {
      const c = all.get(id);
      if (c && !placed.has(id)) { cols[side].append(c); placed.add(id); }
    }
    // 保存データに無いパネル（新しく増えたもの）は既定の列へ
    for (const [id, c] of all) if (!placed.has(id)) cols[LAYOUT_DEFAULT.left.includes(id) ? 'left' : 'right'].append(c);
    for (const [id, c] of all) c.classList.toggle('collapsed', (lay.collapsed || []).includes(id));
  }
  // 各パネルに「移動」「折りたたみ」ボタンを付ける
  for (const card of $$('[data-card]')) {
    const grip = h('button', { class: 'grip', type: 'button', title: 'ドラッグでパネルを移動（左右の列へも移動できます）', 'aria-label': `${card.dataset.title}を移動`, text: '⠿' });
    const fold = h('button', { class: 'fold', type: 'button', title: '折りたたむ／開く', 'aria-label': `${card.dataset.title}を折りたたむ`, text: '▾' });
    fold.addEventListener('click', () => { card.classList.toggle('collapsed'); saveLayout(); if (card.dataset.card === 'preview') drawPreview(); });
    card.prepend(h('div', { class: 'card-ctl' }, grip, fold));
    grip.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      // パネルを DOM 上で動かすとポインターキャプチャが外れるので、window で受ける
      card.classList.add('dragging');
      document.body.classList.add('card-moving');
      const move = ev => {
        const under = document.elementsFromPoint(ev.clientX, ev.clientY).find(el => el === cols.left || el === cols.right || (el.closest && el.closest('.col-left, .col-right')));
        const col = under && (under.closest ? under.closest('.col-left, .col-right') : under);
        for (const c of Object.values(cols)) c.classList.toggle('drop-target', c === col && c !== card.parentElement);
        if (!col) return;
        const others = $$('[data-card]', col).filter(c => c !== card);
        const before = others.find(c => { const r = c.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
        if (before) { if (card.nextElementSibling !== before) col.insertBefore(card, before); }
        else if (col.lastElementChild !== card) col.append(card);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        window.removeEventListener('pointercancel', up);
        card.classList.remove('dragging');
        document.body.classList.remove('card-moving');
        Object.values(cols).forEach(c => c.classList.remove('drop-target'));
        saveLayout();
        drawPreview();
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', up);
    });
  }
  // 列の境目をドラッグして幅を変える
  for (const g of $$('.gutter')) {
    const side = g.dataset.gutter;
    g.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      e.preventDefault();
      g.setPointerCapture(e.pointerId);
      g.classList.add('active');
      document.body.classList.add('col-resizing');
      const start = e.clientX;
      const w0 = cols[side].getBoundingClientRect().width;
      const move = ev => {
        const dx = ev.clientX - start;
        const max = Math.max(260, grid.getBoundingClientRect().width - 420 - (side === 'left' ? cols.right.offsetWidth : cols.left.offsetWidth));
        const w = Math.round(Math.min(max, Math.max(220, w0 + (side === 'left' ? dx : -dx))));
        grid.style.setProperty(side === 'left' ? '--lw' : '--rw', w + 'px');
      };
      const up = () => {
        g.removeEventListener('pointermove', move);
        g.removeEventListener('pointerup', up);
        g.classList.remove('active');
        document.body.classList.remove('col-resizing');
        saveLayout();
        drawPreview();
      };
      g.addEventListener('pointermove', move);
      g.addEventListener('pointerup', up);
    });
    g.addEventListener('dblclick', () => {
      grid.style.setProperty(side === 'left' ? '--lw' : '--rw', LAYOUT_DEFAULT[side === 'left' ? 'lw' : 'rw'] + 'px');
      saveLayout();
    });
  }
  $('#layout-reset').addEventListener('click', () => {
    try { localStorage.removeItem(LAYOUT_KEY); } catch (e) { /* noop */ }
    applyLayout(LAYOUT_DEFAULT);
    drawPreview();
    toast('レイアウトを元に戻しました');
  });
  applyLayout(loadLayout());

  /* ================= 設定ダイアログ ================= */
  const dlg = $('#settings-dlg');
  $('#settings-btn').addEventListener('click', () => {
    $('#set-words').value = state.settings.words.join(', ');
    $('#set-dup-groups').checked = state.settings.dupGroups;
    $('#set-dup-hidden').checked = state.settings.dupHidden;
    $('#set-out').value = state.settings.outRatio;
    dlg.showModal();
  });
  dlg.addEventListener('close', () => {
    if (dlg.returnValue !== 'ok') return;
    state.settings.words = $('#set-words').value.split(/[,、，]/).map(s => s.trim()).filter(Boolean);
    state.settings.dupGroups = $('#set-dup-groups').checked;
    state.settings.dupHidden = $('#set-dup-hidden').checked;
    state.settings.outRatio = Math.min(100, Math.max(1, +$('#set-out').value || 50));
    saveSettings();
    if (state.psd) { runChecks(); renderChecks(); renderTree(); renderDetail(); }
    toast('設定を保存しました');
  });

  /* ================= util ================= */
  function formatBytes(b) {
    if (b < 1024) return b + ' B';
    if (b < 1024 * 1024) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1024 / 1024).toFixed(2) + ' MB';
  }
})();
