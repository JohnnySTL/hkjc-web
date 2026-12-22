/* ==========================================================================
   HKJC Mark Six & Horse Racing Quantitative Web App — Client Engine
   ========================================================================== */

const RED_SET = new Set([1,2,7,8,12,13,18,19,23,24,29,30,34,35,40,45,46]);
const BLUE_SET = new Set([3,4,9,10,14,15,20,25,26,31,36,37,41,42,47,48]);

const ballColorKey = n => RED_SET.has(n) ? 'red' : BLUE_SET.has(n) ? 'blue' : 'green';
const ballColorZh  = n => RED_SET.has(n) ? '紅波' : BLUE_SET.has(n) ? '藍波' : '綠波';
const pad2 = n => String(n).padStart(2, '0');
const renderBall = (n, sz = 'md', extra = '') =>
  `<span class="ball ball-${ballColorKey(n)} ball-${sz} ${extra}">${pad2(n)}</span>`;

function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function zNormMap(obj) {
  const keys = Object.keys(obj);
  const vals = keys.map(k => obj[k]);
  const mean = vals.reduce((a, b) => a + b, 0) / Math.max(vals.length, 1);
  const std = Math.sqrt(vals.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(vals.length, 1)) || 1;
  const out = {};
  for (const k of keys) out[k] = (obj[k] - mean) / std;
  return out;
}
function calcAC(nums) {
  const s = [...nums].sort((a, b) => a - b);
  const d = new Set();
  for (let i = 0; i < s.length; i++) for (let j = i + 1; j < s.length; j++) d.add(s[j] - s[i]);
  return d.size - (s.length - 1);
}
function parseTimeSec(str) {
  if (!str) return null;
  const p = String(str).trim().split('.');
  if (p.length !== 3) return null;
  const m = parseInt(p[0], 10), s = parseInt(p[1], 10), cs = parseInt(p[2], 10);
  return (Number.isNaN(m) || Number.isNaN(s) || Number.isNaN(cs)) ? null : m * 60 + s + cs / 100;
}
function nCr(n, r) {
  if (r < 0 || r > n) return 0;
  if (r === 0 || r === n) return 1;
  r = Math.min(r, n - r);
  let res = 1;
  for (let i = 1; i <= r; i++) res = res * (n - r + i) / i;
  return Math.round(res);
}
function cssVar(name) {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}
let toastTimer = null;
function showToast(msg) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 2600);
}
function openModal(id) { document.getElementById(id).classList.remove('hidden'); }
function closeModal(id) { document.getElementById(id).classList.add('hidden'); }

// Global App State
const state = {
  activeTab: 'ms',
  msDraws: [],
  msWeights: { ewma: 30, over: 25, mark: 25, aff: 20 },
  msSeed: 20261204,
  msLocked: new Set(),
  msExcluded: new Set(),
  msSelectedBall: 11,
  msHistoryLimit: 15,
  msAnalysis: null,

  meeting: null,
  hrWeights: { form: 26, speed: 16, jockey: 15, trainer: 12, handicap: 11, draw: 10, fitness: 6, intent: 4 },
  hrSeed: 20261206,
  hrSelectedRace: 9,
  hrSelectedHorse: null,
  hrLiveOdds: {},
  hrResults: {},
  hrParlayRaces: new Set([3, 7, 9])
};

// Theme Toggle
function initTheme() {
  const saved = localStorage.getItem('hkjc_theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  document.getElementById('theme-toggle').textContent = saved === 'dark' ? '淺色模式' : '深色模式';
}
function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('hkjc_theme', next);
  document.getElementById('theme-toggle').textContent = next === 'dark' ? '淺色模式' : '深色模式';
  renderMsFreqSvg();
  if (state.activeTab === 'hr') renderDrawSvg();
}

function switchTab(tab) {
  state.activeTab = tab;
  const isMs = tab === 'ms';
  document.getElementById('view-ms').classList.toggle('hidden', !isMs);
  document.getElementById('view-hr').classList.toggle('hidden', isMs);
  document.getElementById('tab-ms').classList.toggle('active', isMs);
  document.getElementById('tab-hr').classList.toggle('active', !isMs);
  document.getElementById('tab-ms').setAttribute('aria-selected', String(isMs));
  document.getElementById('tab-hr').setAttribute('aria-selected', String(!isMs));
  if (isMs) renderMsFreqSvg();
  else renderSelectedRace();
}

// ==========================================================================
// TAB 1: MARK SIX ENGINE
// ==========================================================================
function computeMarkSix(draws, wRaw, seed, lockedSet, exclSet) {
  const n = draws.length;
  const sumW = Math.max(wRaw.ewma + wRaw.over + wRaw.mark + wRaw.aff, 1);
  const w = { ewma: wRaw.ewma / sumW, over: wRaw.over / sumW, mark: wRaw.mark / sumW, aff: wRaw.aff / sumW };

  const freqMain = {}, freq30 = {}, ewma = {}, lastSeen = {}, gapLists = {};
  for (let b = 1; b <= 49; b++) { freqMain[b] = 0; freq30[b] = 0; ewma[b] = 0; lastSeen[b] = -1; gapLists[b] = []; }

  const chrono = [...draws].reverse();
  const decay = 0.965;
  for (let idx = 0; idx < n; idx++) {
    const d = chrono[idx];
    const age = n - 1 - idx;
    const wt = Math.pow(decay, age);
    for (const b of d.nums) {
      freqMain[b]++;
      if (age < 30) freq30[b]++;
      ewma[b] += wt;
      if (lastSeen[b] >= 0) gapLists[b].push(idx - lastSeen[b]);
      lastSeen[b] = idx;
    }
    if (age < 30) freq30[d.sp]++;
    ewma[d.sp] += wt * 0.45;
    if (lastSeen[d.sp] >= 0) gapLists[d.sp].push(idx - lastSeen[d.sp]);
    lastSeen[d.sp] = idx;
  }

  const currentGap = {}, avgGap = {}, overRaw = {};
  for (let b = 1; b <= 49; b++) {
    currentGap[b] = lastSeen[b] >= 0 ? (n - 1 - lastSeen[b]) : n;
    avgGap[b] = gapLists[b].length ? (gapLists[b].reduce((a, c) => a + c, 0) / gapLists[b].length) : 7.0;
    overRaw[b] = (currentGap[b] - avgGap[b]) / Math.max(avgGap[b], 1);
  }

  const trans = Array.from({ length: 50 }, () => new Float64Array(50));
  const prevCnt = new Float64Array(50);
  for (let t = 1; t < n; t++) {
    const prev = [...chrono[t - 1].nums, chrono[t - 1].sp];
    for (const i of prev) {
      prevCnt[i]++;
      for (const j of chrono[t].nums) trans[i][j]++;
    }
  }
  const latestAll = [...draws[0].nums, draws[0].sp];
  const markRaw = {};
  for (let j = 1; j <= 49; j++) {
    let s = 0;
    for (const i of latestAll) s += (trans[i][j] + 0.12) / (prevCnt[i] + 1.0);
    markRaw[j] = s / latestAll.length;
  }

  const cooccur = Array.from({ length: 50 }, () => new Uint16Array(50));
  for (const d of chrono) {
    for (let i = 0; i < d.nums.length; i++) for (let j = i + 1; j < d.nums.length; j++) {
      cooccur[d.nums[i]][d.nums[j]]++; cooccur[d.nums[j]][d.nums[i]]++;
    }
  }
  const affRaw = {};
  for (let b = 1; b <= 49; b++) {
    affRaw[b] = Array.from(cooccur[b]).slice(1).sort((a, c) => c - a).slice(0, 6).reduce((a, c) => a + c, 0);
  }

  const zEwma = zNormMap(ewma), zOver = zNormMap(overRaw), zMark = zNormMap(markRaw), zAff = zNormMap(affRaw);
  const comp = {}, expS = {};
  let sumExp = 0;
  for (let b = 1; b <= 49; b++) {
    comp[b] = w.ewma * zEwma[b] + w.over * zOver[b] + w.mark * zMark[b] + w.aff * zAff[b];
    expS[b] = Math.exp(comp[b] * 0.75);
    sumExp += expS[b];
  }
  const probs = {};
  for (let b = 1; b <= 49; b++) probs[b] = expS[b] / sumExp;

  const ranked = Array.from({ length: 49 }, (_, i) => i + 1)
    .filter(b => !exclSet.has(b))
    .sort((a, b) => comp[b] - comp[a]);
  const lockedArr = Array.from(lockedSet).filter(b => !exclSet.has(b)).slice(0, 6);
  const need = 6 - lockedArr.length;
  const pool = ranked.filter(b => !lockedSet.has(b)).slice(0, Math.max(18, need + 6));
  const poolW = pool.map(b => probs[b]);
  const rng = mulberry32(seed);

  function comboQ(c) {
    const sum = c.reduce((x, y) => x + y, 0);
    const odds = c.filter(x => x % 2 === 1).length;
    const highs = c.filter(x => x >= 25).length;
    const colors = new Set(c.map(ballColorKey)).size;
    const zones = new Set(c.map(x => Math.min(Math.floor((x - 1) / 10), 4))).size;
    const ac = calcAC(c);
    let base = 0, syn = 0, pen = 0;
    for (const x of c) base += comp[x];
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) syn += cooccur[c[i]][c[j]];
    if (sum < 115 || sum > 185) pen += 2.5;
    if (odds < 2 || odds > 4) pen += 2.0;
    if (highs < 2 || highs > 4) pen += 2.0;
    if (colors < 3) pen += 1.0;
    if (zones < 4) pen += 0.8;
    if (ac < 6) pen += 1.5;
    return base + 4.0 * (syn / Math.max(n, 1)) - pen;
  }

  const seen = new Map();
  const iters = need === 0 ? 1 : 3500;
  for (let it = 0; it < iters; it++) {
    const chosen = [...lockedArr], av = [...pool], aw = [...poolW];
    for (let k = 0; k < need; k++) {
      let tot = 0; for (let i = 0; i < aw.length; i++) tot += aw[i];
      let r = rng() * tot, acc = 0;
      for (let i = 0; i < aw.length; i++) {
        acc += aw[i];
        if (acc >= r || i === aw.length - 1) { chosen.push(av.splice(i, 1)[0]); aw.splice(i, 1); break; }
      }
    }
    chosen.sort((a, b) => a - b);
    const key = chosen.join(',');
    if (!seen.has(key)) seen.set(key, { nums: chosen, q: comboQ(chosen) });
  }
  const topSets = Array.from(seen.values()).sort((a, b) => b.q - a.q).slice(0, 5);
  const primary = topSets[0].nums;
  const special = ranked.find(b => !primary.includes(b)) || 49;

  return {
    n, latest: draws[0], freqMain, freq30, currentGap, avgGap,
    zEwma, zOver, zMark, zAff, comp, cooccur,
    ranked, primary, special, topSets, pool8: ranked.slice(0, 8)
  };
}

function recomputeMs() {
  const win = parseInt(document.getElementById('ms-window').value, 10);
  const sub = win < state.msDraws.length ? state.msDraws.slice(0, win) : state.msDraws;
  state.msAnalysis = computeMarkSix(sub, state.msWeights, state.msSeed, state.msLocked, state.msExcluded);
  renderMs();
}

function renderMs() {
  const a = state.msAnalysis;
  const parts = a.latest.id.split('/');
  const nextId = parts.length === 2 ? `${parts[0]}/${String(parseInt(parts[1], 10) + 1).padStart(3, '0')}` : '下期';
  document.getElementById('ms-title').textContent = `下期 ${nextId} 量化精選推薦`;
  document.getElementById('ms-window-badge').textContent = `分析 ${a.n} 期 / 總庫 ${state.msDraws.length} 期`;
  document.getElementById('ms-latest-bar').innerHTML =
    `最新攪珠 <strong>${a.latest.id}</strong> (${a.latest.date})：` +
    a.latest.nums.map(b => renderBall(b, 'sm', '')).join(' ') +
    ` <span class="text-muted">+</span> ` + renderBall(a.latest.sp, 'sm', 'ball-sp');

  const tags = [];
  if (state.msLocked.size) tags.push(`鎖膽 ${[...state.msLocked].sort((x,y)=>x-y).join(',')}`);
  if (state.msExcluded.size) tags.push(`排除 ${state.msExcluded.size} 碼`);
  document.getElementById('ms-lock-tag').textContent = tags.join(' · ');

  document.getElementById('ms-primary-row').innerHTML = a.primary.map(b => {
    const sc = Math.round(50 + a.comp[b] * 18);
    return `<div onclick="inspectBall(${b})" style="display:flex;flex-direction:column;align-items:center;gap:4px;cursor:pointer;">
      ${renderBall(b, 'lg', state.msLocked.has(b) ? 'ball-locked' : '')}
      <span class="mono text-muted" style="font-size:0.75rem;">${sc}分</span>
    </div>`;
  }).join('') +
  `<div class="text-muted" style="font-size:1.25rem;font-weight:800;padding-bottom:18px;">+</div>` +
  `<div onclick="inspectBall(${a.special})" style="display:flex;flex-direction:column;align-items:center;gap:4px;cursor:pointer;">
    ${renderBall(a.special, 'lg', 'ball-sp')}
    <span class="text-muted" style="font-size:0.75rem;font-weight:700;">特別號</span>
  </div>`;

  const sum = a.primary.reduce((x, y) => x + y, 0);
  const odds = a.primary.filter(x => x % 2 === 1).length;
  const highs = a.primary.filter(x => x >= 25).length;
  const rC = a.primary.filter(x => RED_SET.has(x)).length;
  const bC = a.primary.filter(x => BLUE_SET.has(x)).length;
  const gC = 6 - rC - bC;
  const ac = calcAC(a.primary);
  document.getElementById('ms-health-grid').innerHTML = `
    <div><div class="text-muted">總和 (115–185)</div><strong class="tnum ${sum>=115&&sum<=185?'text-success':'text-warning'}">${sum}</strong></div>
    <div><div class="text-muted">奇偶比</div><strong class="tnum ${odds>=2&&odds<=4?'text-success':'text-warning'}">${odds}奇 : ${6-odds}偶</strong></div>
    <div><div class="text-muted">大小比</div><strong class="tnum ${highs>=2&&highs<=4?'text-success':'text-warning'}">${6-highs}小 : ${highs}大</strong></div>
    <div><div class="text-muted">紅:藍:綠</div><strong class="tnum">${rC} : ${bC} : ${gC}</strong></div>
    <div><div class="text-muted">AC 複雜度</div><strong class="tnum ${ac>=6?'text-success':'text-warning'}">AC ${ac}</strong></div>
  `;

  document.getElementById('ms-pool8-row').innerHTML = a.pool8.map(b =>
    `<button style="border:0;background:none;padding:0;cursor:pointer;" onclick="inspectBall(${b})">${renderBall(b, 'md')}</button>`
  ).join('');

  document.getElementById('ms-alt-list').innerHTML = a.topSets.slice(1, 5).map((s, idx) => `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:6px 10px;font-size:0.78rem;">
      <span class="text-muted" style="font-weight:700;">組 ${idx + 2}</span>
      <div style="display:flex;gap:4px;">${s.nums.map(b => renderBall(b, 'sm')).join('')}</div>
      <span class="mono text-muted">和 ${s.nums.reduce((x,y)=>x+y,0)}</span>
    </div>
  `).join('');

  // Heatmap
  const vals = Object.values(a.comp);
  const minS = Math.min(...vals), maxS = Math.max(...vals);
  let hm = '';
  for (let b = 1; b <= 49; b++) {
    const pct = Math.round(((a.comp[b] - minS) / Math.max(maxS - minS, 0.01)) * 100);
    const inP = a.primary.includes(b);
    const dot = RED_SET.has(b) ? '#dc2626' : BLUE_SET.has(b) ? '#2563eb' : '#16a34a';
    const cls = [
      'hm-cell',
      state.msSelectedBall === b ? 'selected' : '',
      inP ? 'in-primary' : '',
      state.msExcluded.has(b) ? 'excluded' : ''
    ].join(' ');
    hm += `<button class="${cls}" onclick="inspectBall(${b})">
      <div style="display:flex;justify-content:space-between;align-items:center;">
        <strong class="tnum" style="font-size:0.9rem;">${pad2(b)}</strong>
        <span style="width:8px;height:8px;border-radius:99px;background:${dot};"></span>
      </div>
      <div class="tnum text-muted" style="display:flex;justify-content:space-between;font-size:0.74rem;margin-top:2px;">
        <span>${a.freqMain[b]}次</span><span>G${a.currentGap[b]}</span>
      </div>
      <div class="hm-bar"><div class="hm-bar-fill" style="width:${Math.max(pct, 6)}%;background:${inP ? 'var(--primary)' : 'var(--chart-sub)'};"></div></div>
    </button>`;
  }
  document.getElementById('ms-heatmap').innerHTML = hm;

  renderBallInspector();
  renderMsFreqSvg();
  renderMsHotCold();
  renderMsHistory();
  renderTicketCost();
}

function inspectBall(b) { state.msSelectedBall = b; renderMs(); }

function renderBallInspector() {
  const a = state.msAnalysis;
  const b = state.msSelectedBall;
  const isL = state.msLocked.has(b), isE = state.msExcluded.has(b);
  const partners = [];
  for (let o = 1; o <= 49; o++) if (o !== b) partners.push([o, a.cooccur[b][o]]);
  partners.sort((x, y) => y[1] - x[1]);
  const sc = Math.round(50 + a.comp[b] * 18);

  document.getElementById('ms-inspector').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:12px;">
      <div style="display:flex;align-items:center;gap:10px;">
        ${renderBall(b, 'lg')}
        <div>
          <div style="font-weight:800;font-size:0.95rem;">號碼 ${pad2(b)} · ${ballColorZh(b)}</div>
          <div class="text-muted tnum" style="font-size:0.78rem;">綜合 ${sc}分 · 排名 #${a.ranked.indexOf(b) + 1 || '-'}</div>
        </div>
      </div>
      <div style="display:flex;gap:6px;">
        <button class="btn btn-sm ${isL ? 'btn-primary' : ''}" onclick="toggleMsLock(${b})">${isL ? '已鎖膽' : '鎖定膽'}</button>
        <button class="btn btn-sm ${isE ? 'btn-danger' : ''}" onclick="toggleMsExcl(${b})">${isE ? '已排除' : '排除'}</button>
      </div>
    </div>
    <div class="subtle-box" style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font-size:0.8rem;margin-bottom:12px;">
      <div><div class="text-muted">正碼次數</div><strong class="tnum">${a.freqMain[b]} 次</strong></div>
      <div><div class="text-muted">近 30 期</div><strong class="tnum">${a.freq30[b]} 次</strong></div>
      <div><div class="text-muted">當前遺漏</div><strong class="tnum">${a.currentGap[b]} 期</strong></div>
    </div>
    ${[
      ['近期熱度 (EWMA)', a.zEwma[b]],
      ['遺漏回歸 (Overdue)', a.zOver[b]],
      ['馬可夫轉移 (上期關聯)', a.zMark[b]],
      ['同現親和度', a.zAff[b]]
    ].map(([lbl, z]) => `
      <div class="factor-row">
        <div class="factor-top"><span class="text-muted">${lbl}</span><strong class="mono">${z >= 0 ? '+' : ''}${z.toFixed(2)}σ</strong></div>
        <div class="factor-track"><div class="factor-fill" style="width:${Math.min(Math.max(50 + z * 22, 6), 100)}%;background:${z >= 0 ? 'var(--primary)' : 'var(--warning)'};"></div></div>
      </div>
    `).join('')}
    <div style="margin-top:12px;padding-top:10px;border-top:1px solid var(--border);">
      <div class="text-muted" style="font-size:0.78rem;margin-bottom:6px;">最強同開搭檔 Top 5</div>
      <div style="display:flex;flex-wrap:wrap;gap:6px;">
        ${partners.slice(0, 5).map(([p, cnt]) => `<button class="btn btn-sm" style="border-radius:99px;padding:3px 9px 3px 4px;" onclick="inspectBall(${p})">${renderBall(p, 'sm')} <span class="mono">${cnt}次</span></button>`).join('')}
      </div>
    </div>
  `;
}

function toggleMsLock(b) {
  if (state.msLocked.has(b)) state.msLocked.delete(b);
  else if (state.msLocked.size < 6) { state.msExcluded.delete(b); state.msLocked.add(b); }
  recomputeMs();
}
function toggleMsExcl(b) {
  if (state.msExcluded.has(b)) state.msExcluded.delete(b);
  else { state.msLocked.delete(b); state.msExcluded.add(b); }
  recomputeMs();
}
function clearMsLocks() { state.msLocked.clear(); state.msExcluded.clear(); recomputeMs(); }

function renderTicketCost() {
  const b = Math.min(Math.max(parseInt(document.getElementById('calc-banker').value, 10) || 0, 0), 5);
  const total = Math.max(parseInt(document.getElementById('calc-legs').value, 10) || 6, 6);
  let combos = 0, label = '';
  if (b === 0) {
    combos = nCr(total, 6);
    label = `${total} 碼全複式`;
  } else {
    const legs = Math.max(total - b, 6 - b);
    combos = nCr(legs, 6 - b);
    label = `${b} 膽拖 ${legs} 腳`;
  }
  document.getElementById('calc-cost-out').innerHTML = `
    <div style="display:flex;justify-content:space-between;margin-bottom:4px;"><span>玩法類型：<strong>${label}</strong></span><strong class="mono text-primary">${combos.toLocaleString()} 注</strong></div>
    <div style="display:flex;justify-content:space-between;" class="text-muted"><span>全注 (\$10/注)：<strong class="mono" style="color:var(--text);">\$${(combos * 10).toLocaleString()}</strong></span><span>半注 (\$5/注)：<strong class="mono" style="color:var(--text);">\$${(combos * 5).toLocaleString()}</strong></span></div>
  `;
}

function renderMsFreqSvg() {
  const a = state.msAnalysis;
  if (!a) return;
  const exp = (a.n * 6) / 49;
  document.getElementById('ms-freq-label').textContent = `理論均線 ${exp.toFixed(1)} 次`;
  const maxF = Math.max(...Object.values(a.freqMain), exp + 5);
  const W = 700, H = 200, pL = 32, pR = 10, pT = 14, pB = 26;
  const pw = W - pL - pR, ph = H - pT - pB, bw = pw / 49;
  const expY = pT + ph * (1 - exp / maxF);
  const cMain = cssVar('--primary'), cSub = cssVar('--chart-sub'), cMut = cssVar('--text-muted'), cBor = cssVar('--border'), cWarn = cssVar('--warning');
  let bars = '';
  for (let b = 1; b <= 49; b++) {
    const f = a.freqMain[b], bh = (f / maxF) * ph;
    const x = pL + (b - 1) * bw + 1.5, y = pT + ph - bh;
    const inP = a.primary.includes(b);
    bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${Math.max(bw - 3, 4).toFixed(1)}" height="${bh.toFixed(1)}" rx="2" fill="${inP ? cMain : cSub}" opacity="${inP ? 1 : 0.65}" style="cursor:pointer;" onclick="inspectBall(${b})"><title>${pad2(b)}號: ${f}次 (遺漏${a.currentGap[b]}期)</title></rect>`;
    if (b === 1 || b % 5 === 0 || b === 49) bars += `<text x="${(x + bw / 2 - 1).toFixed(1)}" y="${H - 7}" text-anchor="middle" font-size="12" fill="${cMut}">${b}</text>`;
  }
  document.getElementById('ms-freq-svg').innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:520px;height:auto;">
    <line x1="${pL}" y1="${pT + ph}" x2="${W - pR}" y2="${pT + ph}" stroke="${cBor}" />
    <line x1="${pL}" y1="${expY.toFixed(1)}" x2="${W - pR}" y2="${expY.toFixed(1)}" stroke="${cWarn}" stroke-width="1.5" stroke-dasharray="4 3" />
    <text x="${pL - 4}" y="${(expY + 4).toFixed(1)}" text-anchor="end" font-size="12" fill="${cWarn}">${Math.round(exp)}</text>
    <text x="${pL - 4}" y="${pT + 10}" text-anchor="end" font-size="12" fill="${cMut}">${maxF}</text>
    ${bars}
  </svg>`;
}

function renderMsHotCold() {
  const a = state.msAnalysis;
  const hot = Array.from({ length: 49 }, (_, i) => i + 1).sort((x, y) => a.freqMain[y] - a.freqMain[x]).slice(0, 8);
  const cold = Array.from({ length: 49 }, (_, i) => i + 1).sort((x, y) => a.currentGap[y] - a.currentGap[x]).slice(0, 8);
  const row = (b, right, cls = '') => `<div onclick="inspectBall(${b})" style="cursor:pointer;display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-radius:8px;background:var(--surface-subtle);font-size:0.8rem;">
    <span style="display:inline-flex;align-items:center;gap:6px;">${renderBall(b, 'sm')} ${ballColorZh(b)}</span>
    <strong class="mono ${cls}">${right}</strong>
  </div>`;
  document.getElementById('ms-hotcold').innerHTML = `
    <div style="display:flex;flex-direction:column;gap:6px;"><div class="text-muted" style="font-size:0.78rem;font-weight:700;">最旺熱門 Top 8</div>${hot.map(b => row(b, `${a.freqMain[b]} 次`)).join('')}</div>
    <div style="display:flex;flex-direction:column;gap:6px;"><div class="text-muted" style="font-size:0.78rem;font-weight:700;">最冷遺漏 Top 8</div>${cold.map(b => row(b, `${a.currentGap[b]} 期`, 'text-warning')).join('')}</div>
  `;
}

function runMsBacktest() {
  const testN = Math.min(50, state.msDraws.length - 65);
  let tot = 0, h2 = 0, h3 = 0, maxH = 0;
  for (let i = 0; i < testN; i++) {
    const tgt = state.msDraws[i];
    const res = computeMarkSix(state.msDraws.slice(i + 1), state.msWeights, 7000 + i, new Set(), new Set());
    const tSet = new Set(tgt.nums);
    const m = res.primary.filter(x => tSet.has(x)).length;
    tot += m; if (m >= 2) h2++; if (m >= 3) h3++; if (m > maxH) maxH = m;
  }
  document.getElementById('ms-backtest-box').innerHTML = `
    <div class="subtle-box" style="padding:10px;"><div class="text-muted">模型平均命中 (${testN}期)</div><strong class="mono" style="font-size:1.05rem;">${(tot / Math.max(testN, 1)).toFixed(3)} 碼</strong></div>
    <div class="subtle-box" style="padding:10px;"><div class="text-muted">隨機理論期望值</div><strong class="mono" style="font-size:1.05rem;">0.735 碼</strong></div>
    <div class="subtle-box" style="padding:10px;"><div class="text-muted">中 2 碼以上次數</div><strong class="mono" style="font-size:1.05rem;">${h2} / ${testN}</strong></div>
    <div class="subtle-box" style="padding:10px;"><div class="text-muted">單期最高 / 中3碼+</div><strong class="mono" style="font-size:1.05rem;">${maxH} 碼 (${h3}次)</strong></div>
  `;
}

function renderMsHistory() {
  const q = (document.getElementById('ms-search').value || '').trim();
  const list = state.msDraws.filter(d => {
    if (!q) return true;
    if (d.id.includes(q) || d.date.includes(q)) return true;
    const nq = parseInt(q, 10);
    return !Number.isNaN(nq) && (d.nums.includes(nq) || d.sp === nq);
  });
  const shown = list.slice(0, state.msHistoryLimit);
  document.getElementById('ms-hist-meta').textContent = `顯示 ${shown.length} / 符合 ${list.length} 期（總數據庫 ${state.msDraws.length} 期）`;
  document.getElementById('ms-hist-tbody').innerHTML = shown.map(d => {
    const s = d.nums.reduce((x, y) => x + y, 0);
    const o = d.nums.filter(x => x % 2 === 1).length;
    return `<tr>
      <td class="mono" style="font-weight:700;">${d.id}</td>
      <td class="tnum text-muted">${d.date}</td>
      <td><div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">${d.nums.map(b => renderBall(b, 'sm')).join('')}<span class="text-muted" style="margin:0 3px;">+</span>${renderBall(d.sp, 'sm', 'ball-sp')}</div></td>
      <td class="num-right mono">${s}</td>
      <td class="num-right mono">${o}:${6 - o}</td>
    </tr>`;
  }).join('');
  document.getElementById('ms-more-btn').classList.toggle('hidden', shown.length >= list.length);
}
function loadMoreMsHistory() { state.msHistoryLimit += 30; renderMsHistory(); }

function applyMsPreset(p) {
  const presets = {
    ensemble: { ewma: 30, over: 25, mark: 25, aff: 20 },
    hot:      { ewma: 55, over: 5,  mark: 25, aff: 15 },
    cold:     { ewma: 10, over: 60, mark: 15, aff: 15 },
    markov:   { ewma: 15, over: 15, mark: 50, aff: 20 }
  };
  state.msWeights = { ...presets[p] };
  ['ewma', 'over', 'mark', 'aff'].forEach(k => document.getElementById(`w-${k}`).value = state.msWeights[k]);
  updateMsWeightLabels();
  document.querySelectorAll('#ms-preset-bar .pill-btn').forEach(el => el.classList.toggle('active', el.dataset.p === p));
  recomputeMs();
}
function updateMsWeightLabels() {
  const s = Math.max(state.msWeights.ewma + state.msWeights.over + state.msWeights.mark + state.msWeights.aff, 1);
  ['ewma', 'over', 'mark', 'aff'].forEach(k => document.getElementById(`w-${k}-lbl`).textContent = `${Math.round(state.msWeights[k] / s * 100)}%`);
}
function onMsWeightInput() {
  ['ewma', 'over', 'mark', 'aff'].forEach(k => state.msWeights[k] = +document.getElementById(`w-${k}`).value);
  updateMsWeightLabels();
  recomputeMs();
}
function rerollMarkSix() { state.msSeed = Math.floor(Math.random() * 1e9); recomputeMs(); showToast('已完成新一輪 3,500 次蒙地卡羅優化抽樣'); }
function copyMsTicket() {
  const a = state.msAnalysis;
  const txt = `六合彩推薦正碼: ${a.primary.map(pad2).join(', ')} + 特別號: ${pad2(a.special)}`;
  if (navigator.clipboard) navigator.clipboard.writeText(txt).catch(() => {});
  showToast(`已複製：${txt}`);
}

async function syncMarkSixOnline() {
  const btn = document.getElementById('btn-sync-ms');
  btn.textContent = '同步中...';
  btn.disabled = true;
  try {
    const r = await fetch('/api/marksix/sync', { method: 'POST' });
    const data = await r.json();
    if (data.ok && data.draws) {
      state.msDraws = data.draws;
      recomputeMs();
      runMsBacktest();
      updateGlobalStatus();
      showToast(data.message);
    } else {
      showToast(data.error || '無法連線外網同步');
    }
  } catch (e) {
    showToast('同步請求失敗，請稍後再試');
  } finally {
    btn.textContent = '網上同步最新期';
    btn.disabled = false;
  }
}

async function submitAddDraw() {
  const id = document.getElementById('in-draw-id').value.trim();
  const date = document.getElementById('in-draw-date').value.trim();
  const nums = document.getElementById('in-draw-nums').value.trim().split(/[\s,，;]+/).filter(Boolean).map(Number);
  const sp = parseInt(document.getElementById('in-draw-sp').value, 10);
  const errEl = document.getElementById('in-draw-err');
  errEl.classList.add('hidden');

  const r = await fetch('/api/marksix/add', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id, date, nums, sp })
  });
  const data = await r.json();
  if (!data.ok) {
    errEl.textContent = data.error || '輸入資料有誤';
    errEl.classList.remove('hidden');
    return;
  }
  state.msDraws = data.draws;
  closeModal('modal-add-draw');
  recomputeMs();
  runMsBacktest();
  updateGlobalStatus();
  showToast(`已永久儲存第 ${id} 期並完成重算`);
}

// ==========================================================================
// TAB 2: HKJC HORSE RACING QUANTITATIVE HANDICAPPER
// ==========================================================================
function calcForm(formStr) {
  if (!formStr || formStr.trim() === '-') return { score: null };
  const toks = formStr.split('/').map(s => s.trim()).filter(s => s && s !== '-');
  if (!toks.length) return { score: null };
  const curve = {1:100,2:86,3:75,4:63,5:52,6:43,7:35,8:29,9:24,10:20,11:17,12:14};
  const dw = [0.35, 0.24, 0.17, 0.11, 0.08, 0.05];
  let tw = 0, ws = 0; const parsed = [];
  for (let i = 0; i < Math.min(toks.length, 6); i++) {
    const pos = parseInt(toks[i], 10); if (Number.isNaN(pos)) continue;
    const sc = curve[pos] || 11; ws += sc * dw[i]; tw += dw[i]; parsed.push(sc);
  }
  if (!tw) return { score: null };
  const trend = parsed.length >= 2 ? (parsed[0] - parsed.slice(1).reduce((a,b)=>a+b,0) / (parsed.length - 1)) * 0.15 : 0;
  return { score: ws / tw + trend };
}

function entityRate(dict, name, defW, defP, priorN) {
  const st = dict[name];
  if (!st) return { w: defW, p: defP, rawW: 0, rawP: 0, isGuest: false };
  if (st.runs === 0 && st.guestPriorWin) return { w: st.guestPriorWin, p: st.guestPriorPlace, rawW: st.guestPriorWin, rawP: st.guestPriorPlace, isGuest: true };
  return {
    w: (st.w + priorN * defW) / (st.runs + priorN),
    p: (st.w + st.p2 + st.p3 + priorN * defP) / (st.runs + priorN),
    rawW: st.runs ? st.w / st.runs : 0,
    rawP: st.runs ? (st.w + st.p2 + st.p3) / st.runs : 0,
    isGuest: false
  };
}

function evaluateRace(race, wRaw, seed, mcRuns = 5000) {
  const keys = ['form','speed','jockey','trainer','handicap','draw','fitness','intent'];
  const sumW = Math.max(keys.reduce((a, k) => a + wRaw[k], 0), 1);
  const w = {}; for (const k of keys) w[k] = wRaw[k] / sumW;

  const fallbackDraw = { label: `${state.meeting.venue || ''}${race.surface || ''} ${race.distance}米`, favWin: 28, favPlace: 60, draws: {} };
  const drawObj = (state.meeting.drawStats && (state.meeting.drawStats[race.drawKey] || Object.values(state.meeting.drawStats)[0])) || fallbackDraw;
  const runners = race.runners;
  const avgEffWt = runners.reduce((a, r) => a + (r.wt - (r.claim || 0)), 0) / runners.length;
  const avgRtg = runners.reduce((a, r) => a + r.rtg, 0) / runners.length;

  const rawF = {}; keys.forEach(k => rawF[k] = {});
  const meta = {};

  for (const r of runners) {
    const jr = entityRate(state.meeting.jockeyStats, r.jockey, 0.08, 0.23, 28);
    const tr = entityRate(state.meeting.trainerStats, r.trainer, 0.08, 0.23, 35);
    const fm = calcForm(r.form);
    const isDebut = fm.score === null;
    rawF.form[r.no] = isDebut ? (44.0 + (jr.w - 0.08) * 140 + (tr.w - 0.08) * 100 + (r.rtg - avgRtg) * 0.6) : fm.score;

    const sec = parseTimeSec(r.bestTime);
    const timeDiff = sec !== null ? (race.stdTime - sec) : null;
    rawF.speed[r.no] = timeDiff !== null ? (50.0 + timeDiff * 22.0) : 46.0;
    rawF.jockey[r.no] = jr.w * 0.65 + jr.p * 0.35;
    rawF.trainer[r.no] = tr.w * 0.60 + tr.p * 0.40;

    const dStat = drawObj.draws[String(r.draw)] || { win: 8, place: 24 };
    rawF.draw[r.no] = dStat.win * 0.55 + dStat.place * 0.45;

    const effWt = r.wt - (r.claim || 0);
    const rDelta = r.rtgDelta !== null && r.rtgDelta !== undefined ? r.rtgDelta : 0;
    rawF.handicap[r.no] = (r.rtg - avgRtg) * 0.75 + (avgEffWt - effWt) * 1.15 + Math.max(Math.min(rDelta, 8), -4) * 0.9;

    let daySc = 0;
    if (r.days !== null && r.days !== undefined) {
      if (r.days >= 14 && r.days <= 38) daySc = 1.0;
      else if ((r.days >= 7 && r.days < 14) || (r.days > 38 && r.days <= 65)) daySc = 0.2;
      else if (r.days > 120) daySc = -1.6;
      else daySc = -0.5;
    }
    const hwAbs = r.horseWtDelta !== null && r.horseWtDelta !== undefined ? Math.abs(r.horseWtDelta) : 5;
    rawF.fitness[r.no] = daySc + (hwAbs <= 12 ? 0.5 : hwAbs <= 20 ? -0.4 : -1.1) + (r.age >= 3 && r.age <= 5 ? 0.5 : r.age === 6 ? -0.3 : -1.0);

    const g = r.gear || '';
    const firstGear = ['B1','CP1','V1','PC1','XB1'].some(t => g.includes(t));
    rawF.intent[r.no] = (firstGear ? 1.2 : 0) + (r.ace ? 0.9 : 0) + Math.log1p((r.stakes || 0) / 100000) * 0.45;
    meta[r.no] = { jr, tr, isDebut, timeDiff, effWt, dStat, firstGear };
  }

  const zF = {}; keys.forEach(k => zF[k] = zNormMap(rawF[k]));
  const liveRaceOdds = (state.meeting && state.meeting.liveOdds && state.meeting.liveOdds[String(race.raceNo)]) || {};

  // Fundamental Benter Logit probabilities (excluding scratched runners)
  const totalZ = {}, expU = {}; let sumU = 0;
  for (const r of runners) {
    const lo = liveRaceOdds[String(r.no)];
    const isScr = Boolean(lo && lo.scratched);
    let tz = 0; keys.forEach(k => tz += w[k] * zF[k][r.no]);
    totalZ[r.no] = tz;
    expU[r.no] = isScr ? 0 : Math.exp(1.45 * tz);
    sumU += expU[r.no];
  }
  const modelWinProb = {};
  runners.forEach(r => modelWinProb[r.no] = sumU > 0 ? expU[r.no] / sumU : 0);

  // Market implied probability from HKJC live WIN odds (overround removed)
  let sumImp = 0, validOddsCnt = 0;
  const rawImp = {};
  for (const r of runners) {
    const lo = liveRaceOdds[String(r.no)];
    if (lo && !lo.scratched && lo.win && lo.win > 1.0) {
      rawImp[r.no] = 1 / lo.win;
      sumImp += rawImp[r.no];
      validOddsCnt++;
      // Pre-fill live odds input map unless user already typed a custom override
      const okKey = `${race.raceNo}-${r.no}`;
      if (!state.hrLiveOdds[okKey]) state.hrLiveOdds[okKey] = lo.win;
    }
  }

  // Bill Benter Log-Linear Blending: 50% Fundamental Model + 50% Market Implied Prob
  const hasMarketBlend = validOddsCnt >= 3 && sumImp > 0;
  const winProb = {};
  if (hasMarketBlend) {
    const alpha = 0.50;
    let sumB = 0;
    const rawB = {};
    for (const r of runners) {
      const mp = modelWinProb[r.no];
      const qp = rawImp[r.no] ? (rawImp[r.no] / sumImp) : 0;
      rawB[r.no] = (mp > 0 && qp > 0) ? Math.exp(alpha * Math.log(mp) + (1 - alpha) * Math.log(qp)) : 0;
      sumB += rawB[r.no];
    }
    runners.forEach(r => winProb[r.no] = sumB > 0 ? rawB[r.no] / sumB : modelWinProb[r.no]);
  } else {
    runners.forEach(r => winProb[r.no] = modelWinProb[r.no]);
  }

  const rng = mulberry32(seed + race.raceNo * 97);
  const activeRunners = runners.filter(r => winProb[r.no] > 0);
  const nos = activeRunners.map(r => r.no), probs = nos.map(no => winProb[no]);
  const plcCnt = {}, qCnt = {}, tCnt = {}; runners.forEach(r => plcCnt[r.no] = 0);

  if (nos.length >= 3) {
    for (let s = 0; s < mcRuns; s++) {
      const rn = [...nos], rp = [...probs], top3 = [];
      for (let pos = 0; pos < 3; pos++) {
        let tot = 0; for (let i = 0; i < rp.length; i++) tot += rp[i];
        let u = rng() * tot, acc = 0;
        for (let i = 0; i < rp.length; i++) {
          acc += rp[i];
          if (acc >= u || i === rp.length - 1) { top3.push(rn.splice(i, 1)[0]); rp.splice(i, 1); break; }
        }
      }
      plcCnt[top3[0]]++; plcCnt[top3[1]]++; plcCnt[top3[2]]++;
      const qk = top3[0] < top3[1] ? `${top3[0]}-${top3[1]}` : `${top3[1]}-${top3[0]}`;
      qCnt[qk] = (qCnt[qk] || 0) + 1;
      const tk = top3.join('>');
      tCnt[tk] = (tCnt[tk] || 0) + 1;
    }
  }

  const evaluated = runners.map(r => {
    const m = meta[r.no], wp = winProb[r.no], pp = plcCnt[r.no] / mcRuns;
    const lo = liveRaceOdds[String(r.no)] || {};
    const liveWin = (!lo.scratched && lo.win) ? lo.win : null;
    const livePla = (!lo.scratched && lo.pla) ? lo.pla : null;
    const winEvPct = liveWin ? ((wp * liveWin - 1) * 100) : null;
    const plaEvPct = livePla ? ((pp * livePla - 1) * 100) : null;
    const tags = [];
    if (lo.scratched) tags.push('已退出 SCR');
    else {
      if (lo.drop && lo.drop > 0) tags.push('臨場落飛');
      if (winEvPct !== null && winEvPct >= 5) tags.push(`+EV ${winEvPct.toFixed(0)}%`);
      if (m.isDebut) tags.push('初出潛質'); else if (zF.form[r.no] > 0.85) tags.push('近績強勢');
      if (m.timeDiff !== null && m.timeDiff > 0.35) tags.push('同程快時間');
      if (zF.jockey[r.no] > 0.9) tags.push('王牌騎師');
      if (zF.trainer[r.no] > 0.9) tags.push('當旺馬房');
      if (m.dStat.win >= 12 || m.dStat.place >= 31) tags.push('黃金檔位');
      if (r.claim >= 5) tags.push(`減${r.claim}磅`);
      if (r.ace) tags.push('王牌+');
      if (m.firstGear) tags.push('初加配備');
    }
    const factors = {}; keys.forEach(k => factors[k] = zF[k][r.no]);
    return {
      ...r, ...m, factors,
      scratched: Boolean(lo.scratched),
      liveWin, livePla, isHotFav: Boolean(lo.fav), oddsDrop: lo.drop || 0,
      winEvPct, plaEvPct,
      modelWinProb: modelWinProb[r.no] * 100,
      score: lo.scratched ? 0 : Math.round((50 + totalZ[r.no] * 18) * 10) / 10,
      winProb: wp * 100, placeProb: pp * 100,
      fairOdds: wp > 0 ? Math.round((1 / Math.max(wp, 0.005)) * 10) / 10 : 999,
      tags: tags.slice(0, 3)
    };
  }).sort((a, b) => b.winProb - a.winProb);

  return {
    race, drawObj, runners: evaluated, hasMarketBlend,
    topQ: Object.entries(qCnt).sort((a,b)=>b[1]-a[1]).slice(0, 4).map(([k,v])=>({pair:k.split('-').map(Number),prob:v/mcRuns*100})),
    topT: Object.entries(tCnt).sort((a,b)=>b[1]-a[1]).slice(0, 3).map(([k,v])=>({order:k.split('>').map(Number),prob:v/mcRuns*100}))
  };
}

function evalAllRaces() {
  state.hrResults = {};
  const races = (state.meeting && state.meeting.races) || [];
  if (!races.length) return;
  for (const r of races) {
    state.hrResults[r.raceNo] = evaluateRace(r, state.hrWeights, state.hrSeed, 5000);
  }
  if (!state.hrResults[state.hrSelectedRace]) {
    const best = races.map(r => [r.raceNo, state.hrResults[r.raceNo].runners[0].winProb]).sort((a, b) => b[1] - a[1])[0];
    state.hrSelectedRace = best ? best[0] : races[0].raceNo;
  }
  const validParlay = [...state.hrParlayRaces].filter(no => state.hrResults[no]);
  if (validParlay.length < 2) {
    const top3 = races.map(r => [r.raceNo, state.hrResults[r.raceNo].runners[0].winProb]).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
    state.hrParlayRaces = new Set(top3);
  }
  renderHrOverview();
  renderSelectedRace();
  renderParlay();
}

function buildSimpleAdvice(top, gap) {
  if (top.liveWin) {
    if (top.liveWin <= 1.7) return '賠率偏熱，建議輕注位置(Place)或當過關膽';
    if (top.winEvPct !== null && top.winEvPct >= 4 && top.placeProb >= 62) return `正期望值 +${top.winEvPct.toFixed(0)}%！建議小注獨贏+位置`;
    if (top.placeProb >= 65) return '三甲極穩！建議優先買位置(Place)或小注 W+P';
    if (top.winEvPct !== null && top.winEvPct >= 8) return `賠率有值博 (+${top.winEvPct.toFixed(0)}% EV)，可小注冷敲`;
    return '可作位置/連贏膽，控制注碼小注娛樂';
  }
  return gap >= 8 ? '數據大幅拋離次選，建議開跑前睇實賠率買 W+P' : '三甲穩健，建議開跑前刷新即時賠率再決定';
}

function renderHrOverview() {
  const m = state.meeting;
  const titleEl = document.getElementById('hr-meeting-title');
  const badgeEl = document.getElementById('hr-meeting-badge');
  if (titleEl && m) {
    const dt = m.meetingDate || '';
    const dow = m.dayOfWeek ? ` (${m.dayOfWeek})` : '';
    const session = m.venue === '跑馬地' ? '夜賽' : '賽馬日';
    titleEl.textContent = `${dt}${dow} ${m.venue || ''}${session} — 今日最有信心重心`;
  }
  if (badgeEl && m) {
    const oddsTag = m.oddsUpdatedAt ? ` · 已融合馬會即時賠率 (${m.oddsUpdatedAt})` : ' · 純基本面評分（開售後可刷新賠率）';
    badgeEl.textContent = `騎練榜 ${m.seasonStatsAsOf || '-'}${oddsTag}`;
  }
  const allTop = state.meeting.races.map(r => {
    const res = state.hrResults[r.raceNo];
    const top = res.runners[0], second = res.runners[1];
    const gap = second ? (top.winProb - second.winProb) : 10;
    const evBoost = (top.winEvPct !== null && top.winEvPct > 0) ? Math.min(top.winEvPct * 0.25, 6) : 0;
    const confScore = top.winProb + gap * 0.35 + evBoost;
    return { race: r, top, second, gap, confScore, blended: res.hasMarketBlend };
  }).sort((a, b) => b.confScore - a.confScore);

  document.getElementById('hr-best-bets').innerHTML = allTop.slice(0, 3).map((item, idx) => {
    const stars = item.top.winProb >= 28 ? '★★★★★' : item.top.winProb >= 23 ? '★★★★☆' : '★★★☆☆';
    const oddsLine = item.top.liveWin
      ? `即場 <strong>${item.top.liveWin}倍</strong>${item.top.livePla ? ` / 位置 ${item.top.livePla}倍` : ''}`
      : `公平 ${item.top.fairOdds}倍`;
    return `
    <div class="podium-card ${idx === 0 ? 'rank-1' : ''}" onclick="selectRace(${item.race.raceNo})">
      <div style="display:flex;justify-content:space-between;font-size:0.78rem;">
        <strong class="text-primary">最重心 #${idx + 1} · 第 ${item.race.raceNo} 場 (${item.race.time})</strong>
        <span class="mono" style="color:var(--gold);">${stars}</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;">
        <strong style="font-size:1.08rem;">#${item.top.no} ${item.top.name}</strong>
        <strong class="mono text-success" style="font-size:1rem;">勝 ${item.top.winProb.toFixed(1)}% · 上名 ${item.top.placeProb.toFixed(0)}%</strong>
      </div>
      <div style="display:flex;justify-content:space-between;font-size:0.78rem;" class="text-muted tnum">
        <span>${item.top.jockey}${item.top.claim ? `(-${item.top.claim})` : ''} · ${item.top.draw}檔 · ${item.race.distance}m</span>
        <span>${oddsLine}</span>
      </div>
      <div style="font-size:0.77rem;padding-top:4px;border-top:1px dashed var(--border);color:var(--text);">
        <strong>跟買提示：</strong>${buildSimpleAdvice(item.top, item.gap)}
      </div>
    </div>`;
  }).join('');

  document.getElementById('hr-race-strip').innerHTML = state.meeting.races.map(r => {
    const top = state.hrResults[r.raceNo].runners[0];
    const active = r.raceNo === state.hrSelectedRace;
    return `<button class="race-chip ${active ? 'active' : ''}" onclick="selectRace(${r.raceNo})">
      <div style="display:flex;justify-content:space-between;font-size:0.8rem;font-weight:800;">
        <span>第 ${r.raceNo} 場</span>
        <span class="sub">${r.surface.includes('全天候') ? '泥' : '草'}${r.distance}</span>
      </div>
      <div style="font-size:0.82rem;font-weight:700;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">#${top.no} ${top.name}</div>
      <div class="sub tnum">勝 ${top.winProb.toFixed(1)}% · ${r.className}</div>
    </button>`;
  }).join('');
}

function selectRace(no) {
  state.hrSelectedRace = no;
  state.hrSelectedHorse = null;
  renderHrOverview();
  renderSelectedRace();
}

function renderFormPills(str) {
  if (!str || str === '-') return `<span class="badge">初出馬</span>`;
  return str.split('/').map(t => {
    const n = parseInt(t, 10);
    const c = n === 1 ? 'p1' : n === 2 ? 'p2' : n === 3 ? 'p3' : n === 4 ? 'p4' : '';
    return `<span class="form-pill ${c}">${t}</span>`;
  }).join(' ');
}

function renderSelectedRace() {
  const res = state.hrResults[state.hrSelectedRace];
  if (!res) return;
  const r = res.race;
  const byNo = {}; res.runners.forEach(h => byNo[h.no] = h);
  if (!state.hrSelectedHorse || !byNo[state.hrSelectedHorse]) state.hrSelectedHorse = res.runners[0].no;

  document.getElementById('hr-race-meta').innerHTML = `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
      <h3 class="card-title">第 ${r.raceNo} 場 — ${r.name}</h3>
      <span class="badge badge-primary">${r.className} (${r.ratingRange})</span>
      <span class="badge">${r.surface} ${r.course} · ${r.distance}米</span>
    </div>
    <p class="card-sub tnum">開跑 ${r.time} · 獎金 HK\$${r.prize.toLocaleString()} · 標準時間 ${Math.floor(r.stdTime/60)}.${(r.stdTime%60).toFixed(2).padStart(5,'0')} · 官方三季大熱勝出率 ${res.drawObj.favWin}% / 上名率 ${res.drawObj.favPlace}%</p>
  `;

  const titles = ['首選重心', '次選威脅', '三選配腳'];
  document.getElementById('hr-podium').innerHTML = res.runners.slice(0, 3).map((h, i) => `
    <div class="podium-card ${i === 0 ? 'rank-1' : ''}" onclick="selectHorse(${h.no})">
      <div style="display:flex;justify-content:space-between;font-size:0.78rem;">
        <strong class="${i === 0 ? 'text-primary' : 'text-muted'}">${titles[i]}</strong>
        <span class="mono text-muted">綜合 ${h.score.toFixed(1)}分</span>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:baseline;">
        <strong style="font-size:1.05rem;">#${h.no} ${h.name}</strong>
        <strong class="mono text-success" style="font-size:1rem;">${h.winProb.toFixed(1)}%</strong>
      </div>
      <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:6px;font-size:0.78rem;" class="tnum">
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:5px 7px;"><div class="text-muted">上名率</div><strong>${h.placeProb.toFixed(1)}%</strong></div>
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:5px 7px;"><div class="text-muted">公平賠率</div><strong>${h.fairOdds}倍</strong></div>
        <div style="background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:5px 7px;"><div class="text-muted">檔/實磅</div><strong>${h.draw}檔/${h.effWt}</strong></div>
      </div>
      <div class="text-muted" style="font-size:0.78rem;">${h.jockey}${h.claim ? `(-${h.claim})` : ''} / ${h.trainer}</div>
      <div class="pill-bar">${h.tags.map(t => `<span class="badge">${t}</span>`).join('')}</div>
    </div>
  `).join('');

  document.getElementById('hr-q-list').innerHTML = res.topQ.map(q => {
    const h1 = byNo[q.pair[0]], h2 = byNo[q.pair[1]];
    return `<div style="display:flex;justify-content:space-between;align-items:center;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:7px 10px;font-size:0.8rem;">
      <strong>#${h1.no}${h1.name} × #${h2.no}${h2.name}</strong>
      <strong class="mono text-primary">${q.prob.toFixed(1)}%</strong>
    </div>`;
  }).join('');

  const t4 = res.runners.slice(0, 4);
  document.getElementById('hr-t-list').innerHTML = `
    <div style="display:flex;justify-content:space-between;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:7px 10px;">
      <span class="text-muted">單膽拖 3 腳</span>
      <strong class="tnum">膽 #${t4[0].no}${t4[0].name} 拖 #${t4[1].no}, #${t4[2].no}, #${t4[3].no}</strong>
    </div>
    ${res.topT.slice(0, 2).map((t, i) => `
      <div style="display:flex;justify-content:space-between;background:var(--surface);border:1px solid var(--border);border-radius:8px;padding:7px 10px;">
        <span class="text-muted">三重彩順序 #${i + 1}</span>
        <strong class="mono">#${t.order[0]} → #${t.order[1]} → #${t.order[2]} <span class="text-muted">(${t.prob.toFixed(1)}%)</span></strong>
      </div>
    `).join('')}
  `;

  // Table
  const sortBy = document.getElementById('hr-sort').value;
  const rkMap = {}; res.runners.forEach((h, i) => rkMap[h.no] = i + 1);
  const sorted = [...res.runners].sort((a, b) => {
    if (sortBy === 'no') return a.no - b.no;
    if (sortBy === 'form') return b.factors.form - a.factors.form;
    if (sortBy === 'speed') return b.factors.speed - a.factors.speed;
    if (sortBy === 'ev') {
      const oa = state.hrLiveOdds[`${r.raceNo}-${a.no}`] || 0, ob = state.hrLiveOdds[`${r.raceNo}-${b.no}`] || 0;
      return (ob > 1 ? b.winProb / 100 * ob - 1 : -99) - (oa > 1 ? a.winProb / 100 * oa - 1 : -99);
    }
    return b.winProb - a.winProb;
  });

  document.getElementById('hr-tbody').innerHTML = sorted.map(h => {
    const rk = rkMap[h.no];
    const oddVal = state.hrLiveOdds[`${r.raceNo}-${h.no}`] || '';
    let evHtml = `<span class="text-muted">--</span>`;
    if (oddVal && oddVal > 1) {
      const ev = (h.winProb / 100) * oddVal - 1;
      const cls = ev > 0.1 ? 'text-success' : ev < -0.15 ? 'text-danger' : 'text-muted';
      const lbl = ev > 0.1 ? '超值' : ev < -0.15 ? '過熱' : '合理';
      evHtml = `<strong class="mono ${cls}">${ev >= 0 ? '+' : ''}${(ev * 100).toFixed(0)}% ${lbl}</strong>`;
    }
    const timeCol = h.bestTime
      ? `<div class="mono">${h.bestTime}</div><div class="tnum ${h.timeDiff >= 0 ? 'text-success' : 'text-muted'}" style="font-size:0.75rem;">${h.timeDiff >= 0 ? '快' : '慢'}${Math.abs(h.timeDiff).toFixed(2)}s</div>`
      : `<span class="text-muted">未跑同程</span>`;

    return `<tr onclick="selectHorse(${h.no})" class="${h.no === state.hrSelectedHorse ? 'selected-row' : ''}" style="cursor:pointer;">
      <td class="mono" style="font-weight:800;">${rk <= 3 ? `<span class="badge badge-primary">${rk}</span>` : rk}</td>
      <td>
        <div style="font-weight:800;white-space:nowrap;${h.scratched ? 'text-decoration:line-through;opacity:0.5;' : ''}">#${h.no} ${h.name} ${h.scratched ? '<span class="badge badge-danger">退出</span>' : ''}${h.isHotFav ? '<span class="badge badge-warning">大熱</span>' : ''} ${h.ace ? '<span class="text-warning" title="王牌馬">+</span>' : ''}</div>
        <div class="text-muted" style="font-size:0.75rem;white-space:nowrap;">${h.age}歲 · ${h.gear || '無配備'}${h.days ? ` · 隔${h.days}日` : ' · 初出'}</div>
      </td>
      <td style="white-space:nowrap;">${renderFormPills(h.form)}</td>
      <td style="white-space:nowrap;">
        <div style="font-weight:700;">${h.jockey}${h.claim ? `<span class="text-success">(-${h.claim})</span>` : ''}</div>
        <div class="text-muted" style="font-size:0.75rem;">${h.trainer}</div>
      </td>
      <td class="num-center tnum"><strong>${h.draw}檔</strong><div class="text-muted" style="font-size:0.74rem;">勝${h.dStat.win}%</div></td>
      <td class="num-right mono" style="white-space:nowrap;">
        <div>${h.rtg}分 ${h.rtgDelta !== null ? `<span class="${h.rtgDelta>0?'text-success':h.rtgDelta<0?'text-warning':'text-muted'}">(${h.rtgDelta>0?'+':''}${h.rtgDelta})</span>` : ''}</div>
        <div class="text-muted" style="font-size:0.74rem;">實 ${h.effWt}磅</div>
      </td>
      <td class="num-right" style="white-space:nowrap;">${timeCol}</td>
      <td class="num-right mono" style="font-weight:800;">${h.score.toFixed(1)}</td>
      <td class="num-right mono" style="white-space:nowrap;">
        <strong class="${rk === 1 ? 'text-success' : ''}">${h.winProb.toFixed(1)}%</strong>
        <div class="text-muted" style="font-size:0.74rem;">置 ${h.placeProb.toFixed(0)}%</div>
      </td>
      <td class="num-right mono">${h.fairOdds}倍</td>
      <td class="num-right" style="white-space:nowrap;" onclick="event.stopPropagation()">
        <input type="number" step="0.1" min="1.1" placeholder="賠率" value="${oddVal}" oninput="onLiveOdd(${r.raceNo},${h.no},this.value)" class="input mono" style="width:66px;text-align:right;padding:4px 6px;" />
        <span style="display:inline-block;width:76px;text-align:right;font-size:0.78rem;">${evHtml}</span>
      </td>
    </tr>`;
  }).join('');

  renderHorseDetail();
  renderDrawSvg();
}

function selectHorse(no) { state.hrSelectedHorse = no; renderSelectedRace(); }
function onLiveOdd(rNo, hNo, v) {
  const num = parseFloat(v), key = `${rNo}-${hNo}`;
  if (!Number.isNaN(num) && num > 1) state.hrLiveOdds[key] = num; else delete state.hrLiveOdds[key];
  renderSelectedRace();
}

function renderHorseDetail() {
  const res = state.hrResults[state.hrSelectedRace];
  const h = res.runners.find(x => x.no === state.hrSelectedHorse) || res.runners[0];
  const odd = state.hrLiveOdds[`${res.race.raceNo}-${h.no}`];
  let kellyHtml = '';
  if (odd && odd > 1) {
    const p = h.winProb / 100, b = odd - 1;
    const k = Math.max((b * p - (1 - p)) / b, 0) * 0.25;
    kellyHtml = `<div class="subtle-box" style="display:flex;justify-content:space-between;font-size:0.82rem;margin-bottom:12px;">
      <span>即時賠率 ${odd}倍 · 1/4 Kelly 建議注碼</span>
      <strong class="mono ${k > 0 ? 'text-success' : 'text-danger'}">${k > 0 ? (k * 100).toFixed(1) + '% 資金' : '無正期望值'}</strong>
    </div>`;
  }
  const rows = [
    ['近績走勢狀態', h.factors.form], ['同程速度時間', h.factors.speed],
    ['騎師季內實力', h.factors.jockey], ['練馬師實力', h.factors.trainer],
    ['評分與負磅效率', h.factors.handicap], ['官方三季檔位', h.factors.draw],
    ['體能/休息/體重', h.factors.fitness], ['王牌/首次配備', h.factors.intent]
  ];
  document.getElementById('hr-detail-card').innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:10px;margin-bottom:12px;">
      <div>
        <h3 class="card-title">#${h.no} ${h.name} (${h.brand}) — 8 維度深度拆解</h3>
        <p class="card-sub tnum">${h.jockey} (季內勝 ${(h.jr.rawW*100).toFixed(1)}% / 上名 ${(h.jr.rawP*100).toFixed(1)}%${h.jr.isGuest?'·客串':''}) · ${h.trainer} (勝 ${(h.tr.rawW*100).toFixed(1)}%)</p>
      </div>
      <div style="text-align:right;">
        <strong class="mono text-primary" style="font-size:1.1rem;">勝 ${h.winProb.toFixed(1)}%</strong>
        <div class="text-muted tnum" style="font-size:0.78rem;">公平 ${h.fairOdds}倍</div>
      </div>
    </div>
    ${kellyHtml}
    ${rows.map(([lbl, z]) => `
      <div class="factor-row">
        <div class="factor-top"><span class="text-muted">${lbl}</span><strong class="mono">${z >= 0 ? '+' : ''}${z.toFixed(2)}σ</strong></div>
        <div class="factor-track"><div class="factor-fill" style="width:${Math.min(Math.max(50 + z * 22, 5), 100)}%;background:${z >= 0.4 ? 'var(--success)' : z <= -0.4 ? 'var(--danger)' : 'var(--primary)'};"></div></div>
      </div>
    `).join('')}
    <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;margin-top:12px;padding-top:10px;border-top:1px solid var(--border);font-size:0.8rem;" class="tnum">
      <div><span class="text-muted">體重：</span><strong>${h.horseWt}磅</strong>${h.horseWtDelta !== null ? ` (${h.horseWtDelta>0?'+':''}${h.horseWtDelta})` : ''}</div>
      <div><span class="text-muted">今季獎金：</span><strong>\$${(h.stakes/10000).toFixed(1)}萬</strong></div>
      <div><span class="text-muted">裝備：</span><strong>${h.gear || '無'}</strong></div>
    </div>
  `;
}

function renderDrawSvg() {
  const res = state.hrResults[state.hrSelectedRace];
  if (!res) return;
  const dObj = res.drawObj;
  document.getElementById('hr-draw-title').textContent = `官方檔位統計 — ${dObj.label}`;
  document.getElementById('hr-draw-fav').textContent = `大熱勝出 ${dObj.favWin}% · 上名 ${dObj.favPlace}%`;
  const top3Draws = new Set(res.runners.slice(0, 3).map(h => h.draw));
  const selHorse = res.runners.find(h => h.no === state.hrSelectedHorse);
  const dKeys = Object.keys(dObj.draws).map(Number).sort((a, b) => a - b);
  const maxP = Math.max(...dKeys.map(k => dObj.draws[String(k)].place), 45);
  const W = 540, H = 220, pL = 34, pR = 12, pT = 18, pB = 34;
  const pw = W - pL - pR, ph = H - pT - pB, bw = pw / dKeys.length;
  const cMain = cssVar('--primary'), cSub = cssVar('--chart-sub'), cMut = cssVar('--text-muted'), cBor = cssVar('--border'), cGold = cssVar('--gold');

  let bars = '';
  dKeys.forEach((d, idx) => {
    const info = dObj.draws[String(d)];
    const x = pL + idx * bw + 4, width = Math.max(bw - 8, 12);
    const pH = (info.place / maxP) * ph, wH = (info.win / maxP) * ph;
    const isTop = top3Draws.has(d), isSel = selHorse && selHorse.draw === d;
    bars += `<rect x="${x.toFixed(1)}" y="${(pT + ph - pH).toFixed(1)}" width="${width.toFixed(1)}" height="${pH.toFixed(1)}" rx="3" fill="${cSub}" opacity="0.4"><title>${d}檔: 勝率 ${info.win}% / 上名率 ${info.place}%</title></rect>`;
    bars += `<rect x="${x.toFixed(1)}" y="${(pT + ph - wH).toFixed(1)}" width="${width.toFixed(1)}" height="${wH.toFixed(1)}" rx="3" fill="${isSel ? cGold : cMain}" opacity="${isTop ? 1 : 0.78}"><title>${d}檔: 勝率 ${info.win}% / 上名率 ${info.place}%</title></rect>`;
    bars += `<text x="${(x + width/2).toFixed(1)}" y="${(pT + ph - pH - 4).toFixed(1)}" text-anchor="middle" font-size="12" fill="${cMut}">${info.place}%</text>`;
    bars += `<text x="${(x + width/2).toFixed(1)}" y="${H - 14}" text-anchor="middle" font-size="12" font-weight="${isTop ? '700' : '400'}" fill="${isSel ? cGold : isTop ? cMain : cMut}">${d}檔</text>`;
    if (isTop) bars += `<circle cx="${(x + width/2).toFixed(1)}" cy="${H - 4}" r="3" fill="${isSel ? cGold : cMain}" />`;
  });
  document.getElementById('hr-draw-svg').innerHTML = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;min-width:440px;height:auto;">
    <line x1="${pL}" y1="${pT + ph}" x2="${W - pR}" y2="${pT + ph}" stroke="${cBor}" />
    <text x="${pL - 5}" y="${pT + 10}" text-anchor="end" font-size="12" fill="${cMut}">${maxP}%</text>
    <text x="${pL - 5}" y="${pT + ph}" text-anchor="end" font-size="12" fill="${cMut}">0%</text>
    ${bars}
  </svg>
  <div class="text-muted" style="display:flex;gap:14px;flex-wrap:wrap;font-size:0.78rem;margin-top:4px;">
    <span>■ 深色：勝出率%</span><span>■ 淺色：三甲上名率%</span><span>● 圓點：本場模型前三心水檔位（金色為當前選中馬）</span>
  </div>`;
}

// Multi-Race Parlay (過關)
function toggleParlayRace(rNo) {
  if (state.hrParlayRaces.has(rNo)) state.hrParlayRaces.delete(rNo);
  else if (state.hrParlayRaces.size < 4) state.hrParlayRaces.add(rNo);
  else showToast('最多選擇 4 場串關');
  renderParlay();
}
function selectTop3Parlay() {
  const top3 = state.meeting.races.map(r => [r.raceNo, state.hrResults[r.raceNo].runners[0].winProb])
    .sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
  state.hrParlayRaces = new Set(top3);
  renderParlay();
}
function renderParlay() {
  document.getElementById('hr-parlay-picker').innerHTML = state.meeting.races.map(r => {
    const top = state.hrResults[r.raceNo].runners[0];
    const on = state.hrParlayRaces.has(r.raceNo);
    return `<button class="pill-btn ${on ? 'active' : ''}" onclick="toggleParlayRace(${r.raceNo})">R${r.raceNo} #${top.no}${top.name}</button>`;
  }).join('');

  const sel = [...state.hrParlayRaces].sort((a, b) => a - b).filter(no => state.hrResults[no]);
  if (sel.length < 2) {
    document.getElementById('hr-parlay-out').innerHTML = `<span class="text-muted" style="font-size:0.84rem;">請選擇至少 2 場賽事以計算過關聯合命中率。</span>`;
    return;
  }
  let winP = 1, plcP = 1, fairWinMult = 1;
  const legNames = sel.map(no => {
    const h = state.hrResults[no].runners[0];
    winP *= h.winProb / 100;
    plcP *= h.placeProb / 100;
    fairWinMult *= h.fairOdds;
    return `R${no} #${h.no}${h.name}`;
  });
  document.getElementById('hr-parlay-out').innerHTML = `
    <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:12px;font-size:0.85rem;">
      <div><strong>${sel.length} 串 1 過關組合：</strong>${legNames.join(' × ')}</div>
      <div style="display:flex;gap:16px;flex-wrap:wrap;" class="mono">
        <span>獨贏全中機率：<strong class="text-primary">${(winP * 100).toFixed(2)}%</strong>（公平 ${fairWinMult.toFixed(1)}倍）</span>
        <span>位置全入三甲：<strong class="text-success">${(plcP * 100).toFixed(1)}%</strong></span>
      </div>
    </div>
  `;
}

function applyHrPreset(p) {
  const m = {
    balanced:    { form:26, speed:16, jockey:15, trainer:12, handicap:11, draw:10, fitness:6, intent:4 },
    speed:       { form:34, speed:28, jockey:10, trainer:8,  handicap:10, draw:4,  fitness:4, intent:2 },
    connections: { form:18, speed:10, jockey:24, trainer:20, handicap:8,  draw:14, fitness:2, intent:4 },
    sprint:      { form:24, speed:22, jockey:14, trainer:10, handicap:8,  draw:16, fitness:3, intent:3 }
  };
  state.hrWeights = { ...m[p] };
  Object.entries(state.hrWeights).forEach(([k, v]) => document.getElementById(`hw-${k}`).value = v);
  updateHrWeightLabels();
  document.querySelectorAll('#hr-preset-bar .pill-btn').forEach(el => el.classList.toggle('active', el.dataset.p === p));
  evalAllRaces();
}
function updateHrWeightLabels() {
  const keys = Object.keys(state.hrWeights);
  const s = Math.max(keys.reduce((a, k) => a + state.hrWeights[k], 0), 1);
  keys.forEach(k => document.getElementById(`hw-${k}-l`).textContent = `${Math.round(state.hrWeights[k] / s * 100)}%`);
}
function onHrWeightInput() {
  Object.keys(state.hrWeights).forEach(k => state.hrWeights[k] = +document.getElementById(`hw-${k}`).value);
  updateHrWeightLabels();
  evalAllRaces();
}
function rerollRaces() { state.hrSeed = Math.floor(Math.random() * 1e9); evalAllRaces(); showToast('已完成全日 11 場 5,000 次蒙地卡羅重算'); }

async function submitCustomRace() {
  const name = document.getElementById('cr-name').value.trim() || '自訂讓賽';
  const drawKey = document.getElementById('cr-drawkey').value;
  const classNum = parseInt(document.getElementById('cr-class').value, 10);
  const stdTime = parseFloat(document.getElementById('cr-std').value) || 69.25;
  const lines = document.getElementById('cr-lines').value.trim().split('\n').filter(Boolean);
  const errEl = document.getElementById('cr-err'); errEl.classList.add('hidden');
  const runners = [];
  for (const line of lines) {
    const p = line.split(/[,，\t]+/).map(s => s.trim());
    if (p.length < 8) continue;
    runners.push({
      no: parseInt(p[0], 10) || (runners.length + 1), name: p[1] || `賽駒${runners.length + 1}`,
      brand: 'CUSTOM', form: p[2] || '-', wt: parseInt(p[3], 10) || 125, jockey: p[4] || '潘頓',
      claim: 0, draw: parseInt(p[5], 10) || 1, trainer: p[6] || '蔡約翰', rtg: parseInt(p[7], 10) || 52,
      rtgDelta: 0, horseWt: 1120, horseWtDelta: 0, bestTime: p[8] || '', age: 4, stakes: 150000, ace: false, days: 24, gear: p[9] || ''
    });
  }
  const isAwt = drawKey.startsWith('AWT');
  const dist = parseInt(drawKey.split('_').pop(), 10) || 1200;
  const clsMap = { 2: '第二班', 3: '第三班', 4: '第四班', 5: '第五班' };
  const r = await fetch('/api/races/custom', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name, drawKey, classNum, className: clsMap[classNum] || '第四班',
      surface: isAwt ? '全天候跑道' : '草地', course: isAwt ? '泥地' : 'C+3 賽道', distance: dist, stdTime, runners
    })
  });
  const data = await r.json();
  if (!data.ok) { errEl.textContent = data.error || '建立失敗'; errEl.classList.remove('hidden'); return; }
  state.meeting = data.meeting;
  state.hrSelectedRace = data.race.raceNo;
  closeModal('modal-custom-race');
  evalAllRaces();
  updateGlobalStatus();
  showToast(`已儲存第 ${data.race.raceNo} 場「${name}」並完成運算`);
}

// ==========================================================================
// SELF-UPDATE & LIVE DATA SYNC ENGINE
// ==========================================================================
let appMeta = { version: '2.1.0', runtime: 'web', autoUpdateOnStart: true, updateUrl: '', lastDataUpdate: '' };
let pendingUpdateInfo = null;

function updateGlobalStatus() {
  const latest = state.msDraws[0];
  const venue = (state.meeting && state.meeting.venue) || '香港';
  const mDate = (state.meeting && state.meeting.meetingDate) || '';
  const rCount = state.meeting ? state.meeting.races.length : 0;
  const hCount = state.meeting ? state.meeting.races.reduce((a, r) => a + r.runners.length, 0) : 0;
  document.getElementById('global-status').textContent =
    `六合彩 ${state.msDraws.length} 期 (最新 ${latest ? latest.id : '-'}) · ${mDate} ${venue} ${rCount} 場共 ${hCount} 匹賽駒`;
}

async function syncOddsOnline() {
  const btn = document.getElementById('btn-sync-odds');
  if (btn) { btn.textContent = '刷新賠率中...'; btn.disabled = true; }
  try {
    const r = await fetch('/api/odds/sync', { method: 'POST' });
    const data = await r.json();
    if (data.meeting) {
      state.meeting = data.meeting;
      state.hrLiveOdds = {};
      evalAllRaces();
      updateGlobalStatus();
    }
    showToast(data.message || data.error || '賠率已刷新');
  } catch (e) {
    showToast('刷新馬會即時賠率失敗，請檢查網絡');
  } finally {
    if (btn) { btn.textContent = '刷新馬會即時賠率'; btn.disabled = false; }
  }
}

async function syncRacesOnline() {
  const btn = document.getElementById('btn-sync-hr');
  if (btn) { btn.textContent = '更新排位中...'; btn.disabled = true; }
  try {
    const r = await fetch('/api/races/sync', { method: 'POST' });
    const data = await r.json();
    if (data.ok && data.meeting) {
      state.meeting = data.meeting;
      state.hrLiveOdds = {};
      state.hrSelectedRace = null;
      state.hrSelectedHorse = null;
      state.hrParlayRaces = new Set();
      evalAllRaces();
      updateGlobalStatus();
      showToast(data.message || `已更新 ${data.meeting.meetingDate} ${data.meeting.venue} 排位表`);
    } else {
      showToast(data.error || '未能更新排位表');
    }
  } catch (e) {
    showToast('賽事更新請求失敗，請檢查網絡連線');
  } finally {
    if (btn) { btn.textContent = '更新賽事排位'; btn.disabled = false; }
  }
}

async function updateAllData(silent = false) {
  const topBtn = document.getElementById('btn-update-all');
  const modBtn = document.getElementById('btn-upd-data-modal');
  if (topBtn) { topBtn.textContent = '同步中...'; topBtn.disabled = true; }
  if (modBtn) { modBtn.textContent = '同步中...'; modBtn.disabled = true; }
  try {
    const r = await fetch('/api/update/all', { method: 'POST' });
    const data = await r.json();
    if (data.marksix && data.marksix.draws) {
      state.msDraws = data.marksix.draws;
      recomputeMs();
      runMsBacktest();
    }
    if (data.racing && data.racing.meeting) {
      state.meeting = data.racing.meeting;
      state.hrLiveOdds = {};
      state.hrSelectedRace = null;
      state.hrSelectedHorse = null;
      state.hrParlayRaces = new Set();
      evalAllRaces();
    }
    if (data.updatedAt) {
      appMeta.lastDataUpdate = data.updatedAt;
      const stEl = document.getElementById('upd-data-status');
      if (stEl) stEl.textContent = `上次數據同步：${data.updatedAt}`;
    }
    updateGlobalStatus();
    if (!silent || (data.marksix && data.marksix.added > 0)) {
      showToast(data.message || '全部數據已同步至最新狀態');
    }
  } catch (e) {
    if (!silent) showToast('一鍵更新失敗，請檢查網絡連線');
  } finally {
    if (topBtn) { topBtn.textContent = '一鍵更新數據'; topBtn.disabled = false; }
    if (modBtn) { modBtn.textContent = '立即同步全部'; modBtn.disabled = false; }
  }
}

async function loadAppMeta() {
  try {
    const r = await fetch('/api/version');
    if (!r.ok) return;
    appMeta = await r.json();
    const verBtn = document.getElementById('btn-app-update');
    if (verBtn) verBtn.textContent = `v${appMeta.version}`;
    const rtEl = document.getElementById('upd-runtime-info');
    if (rtEl) rtEl.textContent = `目前版本 v${appMeta.version} (${appMeta.runtime === 'exe' ? 'Windows 獨立執行檔' : '網頁伺服器版'})`;
    const autoChk = document.getElementById('cfg-auto-start');
    if (autoChk) autoChk.checked = Boolean(appMeta.autoUpdateOnStart);
    const urlIn = document.getElementById('cfg-update-url');
    if (urlIn) urlIn.value = appMeta.updateUrl || '';
    const stEl = document.getElementById('upd-data-status');
    if (stEl) stEl.textContent = `上次數據同步：${appMeta.lastDataUpdate || (state.meeting && state.meeting.updatedAt) || '內置最新數據'}`;
  } catch (_) {}
}

function openUpdaterModal() {
  loadAppMeta();
  openModal('modal-updater');
}

async function saveUpdaterConfig() {
  const autoUpdateOnStart = document.getElementById('cfg-auto-start').checked;
  const updateUrl = document.getElementById('cfg-update-url').value.trim();
  try {
    const r = await fetch('/api/config', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoUpdateOnStart, updateUrl })
    });
    const data = await r.json();
    if (data.ok) {
      appMeta.autoUpdateOnStart = autoUpdateOnStart;
      appMeta.updateUrl = updateUrl;
      showToast('已儲存更新設定');
    } else {
      showToast(data.error || '儲存設定失敗');
    }
  } catch (_) {
    showToast('儲存設定失敗');
  }
}

async function checkAppUpdate(silent = false) {
  const resEl = document.getElementById('upd-app-result');
  const doBtn = document.getElementById('btn-do-self-upd');
  const chkBtn = document.getElementById('btn-check-app-upd');
  const urlInput = document.getElementById('cfg-update-url');
  const updateUrl = urlInput ? urlInput.value.trim() : appMeta.updateUrl;
  if (!updateUrl) {
    if (!silent && resEl) resEl.textContent = '請先貼上 version.json 網址（例如 Google Drive 分享連結或 GitHub Raw 連結）。';
    return;
  }
  if (chkBtn) { chkBtn.textContent = '檢查中...'; chkBtn.disabled = true; }
  try {
    const r = await fetch('/api/app/check-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ updateUrl })
    });
    const data = await r.json();
    if (!data.ok) {
      if (!silent && resEl) resEl.textContent = `檢查失敗：${data.error}`;
      return;
    }
    if (data.hasUpdate) {
      pendingUpdateInfo = data;
      const verBtn = document.getElementById('btn-app-update');
      if (verBtn) {
        verBtn.textContent = `有新版本 v${data.latestVersion}`;
        verBtn.classList.add('btn-primary');
      }
      if (resEl) resEl.innerHTML = `<strong class="text-success">發現新版本 v${data.latestVersion}</strong>（${data.releaseDate || ''}）：${data.notes || ''}`;
      if (doBtn && data.downloadUrl) doBtn.classList.remove('hidden');
      if (silent) showToast(`發現新版本 v${data.latestVersion}，點擊右上角即可更新`);
    } else {
      pendingUpdateInfo = null;
      if (doBtn) doBtn.classList.add('hidden');
      if (!silent && resEl) resEl.textContent = `已經係最新版本 (v${appMeta.version})。`;
    }
  } catch (_) {
    if (!silent && resEl) resEl.textContent = '無法連線檢查更新，請檢查網絡或連結權限。';
  } finally {
    if (chkBtn) { chkBtn.textContent = '檢查程式新版本'; chkBtn.disabled = false; }
  }
}

async function triggerSelfUpdate() {
  if (!pendingUpdateInfo || !pendingUpdateInfo.downloadUrl) return;
  const doBtn = document.getElementById('btn-do-self-upd');
  const resEl = document.getElementById('upd-app-result');
  if (doBtn) { doBtn.textContent = '下載並套用更新中...'; doBtn.disabled = true; }
  try {
    const r = await fetch('/api/app/self-update', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        downloadUrl: pendingUpdateInfo.downloadUrl,
        sha256: pendingUpdateInfo.sha256 || '',
        version: pendingUpdateInfo.latestVersion || ''
      })
    });
    const data = await r.json();
    if (data.ok) {
      if (resEl) resEl.innerHTML = `<strong class="text-success">${data.message}</strong>`;
      showToast(data.message || '更新完成，程式正在重新啟動...');
      if (data.restarting) {
        setTimeout(() => location.reload(), 3200);
      }
    } else {
      if (resEl) resEl.textContent = `更新失敗：${data.error}`;
      showToast(data.error || '自我更新失敗');
      if (doBtn) { doBtn.textContent = '立即下載並更新 .exe'; doBtn.disabled = false; }
    }
  } catch (_) {
    if (resEl) resEl.textContent = '正在重啟新版本，請於數秒後重新整理頁面...';
    setTimeout(() => location.reload(), 3200);
  }
}

// Bootstrap
async function init() {
  initTheme();
  try {
    const [msRes, hrRes] = await Promise.all([fetch('/api/marksix'), fetch('/api/races')]);
    const msJson = await msRes.json();
    const hrJson = await hrRes.json();
    state.msDraws = msJson.draws;
    state.meeting = hrJson;
    updateGlobalStatus();
    recomputeMs();
    runMsBacktest();
    evalAllRaces();
    await loadAppMeta();
    if (appMeta.autoUpdateOnStart) {
      updateAllData(true);
    }
    if (appMeta.updateUrl) {
      checkAppUpdate(true);
    }
  } catch (err) {
    document.getElementById('global-status').textContent = '無法連線後端 API，請檢查伺服器狀態。';
    console.error(err);
  }
}
document.addEventListener('DOMContentLoaded', init);
