import { scoreAll, scoreRule, ruleMax, parts, streak, decide, indexZone, levelFor, signalBoard, positionStats, attachExtremes } from './scoring.js?v=__V__';

const app = document.getElementById('app');
const S = { config: null, latest: null, history: [], charts: [], sc: null, bt: [], rows: [] };
const esc = s => String(s ?? '').replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const usd = n => n == null ? '—' : '$' + Math.round(n).toLocaleString('en-US');
const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const CHEV = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
const SIDE = { cbs: { name: '抄底', cls: 'buy' }, cts: { name: '止盈', cls: 'sell' } };

function ago(iso) {
  if (!iso) return '—';
  const m = Math.round((Date.now() - new Date(iso)) / 60000);
  if (m < 1) return '剛剛';
  if (m < 60) return `${m} 分鐘前`;
  if (m < 60 * 48) return `${Math.round(m / 60)} 小時前`;
  return `${Math.round(m / 1440)} 天前`;
}
const twTime = iso => iso ? new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', hour12: false, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '—';
const shortDate = d => { const [, m, dd] = d.split('-'); return `${+m}/${+dd}`; };

const noScore = def => !['core', 'aux'].includes(def.tier || 'core');
function fmtVal(def, ind) {
  if (!ind || ind.value == null) return '—';
  if (def.type === 'state') return def.states[ind.value] ?? ind.value;
  if (ind.display) return ind.display;
  const v = Number(ind.value), dp = def.decimals ?? 2;
  return (Math.abs(v) >= 1000 ? v.toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp }) : v.toFixed(dp)) + (def.unit || '');
}
// 規則摘要（評分規則頁表格用）
function ruleText(rule, def) {
  if (!rule) return '<span class="sub">不計分</span>';
  const lines = parts(rule).map(p => {
    const head = rule.parts ? `<span class="sub">${esc(p.label)}</span><br>` : '';
    if (p.states) return head + Object.values(p.states).filter(s => s.pts > 0).map(s => `${esc(s.range)} → ${s.pts} 分`).join('<br>');
    return head + [...p.tiers].sort((a, b) => a.pts - b.pts).map(t => `${esc(t.range)} → ${t.pts} 分`).join('<br>');
  });
  return lines.join('<br>') + (rule.parts ? `<br><span class="sub">取最高，上限 ${ruleMax(rule)} 分</span>` : '');
}

async function load() {
  const get = p => fetch(p, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(p + ' ' + r.status); return r.json(); });
  [S.config, S.latest, S.history] = await Promise.all([get('config/indicators.json'), get('data/latest.json'), get('data/history.json')]);
  document.getElementById('siteName').textContent = S.config.siteName || 'BTC 週期雷達';
  S.sc = scoreAll(S.config, S.latest.indicators);
  try { S.lm = await get('data/liqmap.json'); } catch { S.lm = null; }
  try { S.rv = await get('data/review.json'); } catch { S.rv = null; }
  try { S.cb = await get('data/combos.json'); } catch { S.cb = null; }
  try { S.rg = await get('data/regime.json'); } catch { S.rg = null; }
  try { S.an = await get('data/anomalies.json'); } catch { S.an = null; }
  // 最新一份日報判斷紀錄（含重大新聞）：今天的還沒產出就用前一天
  S.jn = null;
  for (const d of [S.latest.date, new Date(Date.parse(S.latest.date) - 864e5).toISOString().slice(0, 10)]) { try { S.jn = await get(`data/journal/${d}.json`); break; } catch {} }
  try { const b = await get('data/backtest.json'); S.bt = b.rows.map(r => Object.fromEntries(b.fields.map((f, i) => [f, r[i]]))); } catch { S.bt = []; }
  // 每日序列（用於變化量、持續天數）：優先用回測，沒有就用歷史快照；最後一天換成今天的即時分數
  const base = S.bt.length ? S.bt : S.history.filter(h => !h.legacy).map(h => ({ date: h.date, price: h.btcPrice, cbs: h.cbs, cts: h.cts, idx: h.idx ?? null }));
  const lastBt = S.bt.at(-1);
  S.rows = attachExtremes(S.config, base.filter(r => r.date < S.latest.date), S.history).concat([{ date: S.latest.date, price: S.latest.btcPrice, cbs: S.sc.cbs.score, cts: S.sc.cts.score, idx: S.latest.index ?? null, ext: (S.sc.cbs.extremes || []).map(x => x.id),
    cbsConfirm: S.sc.cbs.confirm.pct, ctsConfirm: S.sc.cts.confirm.pct, ma50w: lastBt?.ma50w ?? null, etf30p: lastBt?.etf30p ?? null, ethPct: S.latest.indicators.ethbtc?.fields?.p ?? lastBt?.ethPct ?? null }]);
  S.dec = decide(S.config, S.sc, S.rows, S.latest.index);
  try { S.sig = signalBoard(S.config, S.rows); } catch (e) { console.warn(e); S.sig = null; }
  try { S.ps = positionStats(S.config, S.rows, S.dec.ledger); } catch (e) { console.warn(e); S.ps = null; }
}

// 判讀區間（bands）：依數值落在哪一段給出文字判讀
function bandOf(def, ind) {
  if (!def.bands || !ind) return null;
  const v = def.bandField ? ind.fields?.[def.bandField] : ind.value;
  if (v == null || !Number.isFinite(+v)) return null;
  return def.bands.find(b => b.to == null || +v < b.to) || null;
}
const toneCls = t => ({ buy: 'buy', sell: 'sell', warn: 'warn' })[t] || 'neu';

// ---------- 指標說明視窗 ----------
const modal = document.getElementById('modal');
const modalBody = document.getElementById('modalBody');
let lastFocus = null;

function tierRows(side, def, rule, res) {
  const color = SIDE[side].cls;
  const max = ruleMax(rule);
  return parts(rule).map((p, i) => {
    const r = res.parts[i];
    let rows;
    if (p.states) {
      rows = Object.entries(p.states).sort((a, b) => b[1].pts - a[1].pts).map(([k, s]) => ({ pts: s.pts, range: s.range, state: s.state, cur: !r.missing && r.tier === k }));
    } else {
      rows = [...p.tiers].sort((a, b) => b.pts - a.pts).map(t => ({ pts: t.pts, range: t.range, state: t.state, cur: !r.missing && r.tier === t }));
      if (p.zero) rows.push({ pts: 0, range: p.zero[0], state: p.zero[1], cur: !r.missing && !r.tier });
    }
    const v = r.missing ? null : (p.field ? (S.latest.indicators[def.id]?.fields?.[p.field]) : null);
    return `${rule.parts ? `<div class="part-lab">${esc(p.label)}${v != null ? `<span class="mono">目前 ${esc(v)}${esc(p.unit || '')}</span>` : ''}</div>` : ''}
      <ul class="tiers">${rows.map(x => `<li class="tier ${color} ${x.cur ? 'cur' : ''}" style="--a:${x.pts / max}">
        <b class="mono">${x.pts} 分</b><span class="rng">${esc(x.range)}</span><span class="st">${esc(x.state)}</span>${x.cur ? '<em>目前</em>' : ''}</li>`).join('')}</ul>`;
  }).join('') + (rule.parts ? `<p class="sub">各項取最高分，最高 ${max} 分。</p>` : '');
}

function verdict(def, side, rule, res) {
  if (!rule) return '';
  if (res.missing) return `${SIDE[side].name}：尚無數值。`;
  const hit = res.parts.map((r, i) => {
    const p = parts(rule)[i];
    if (!r.tier) return null;
    return p.states ? p.states[r.tier] : r.tier;
  }).filter(Boolean).sort((a, b) => b.pts - a.pts)[0];
  if (!res.pts) return `${SIDE[side].name}：未進入計分區間。`;
  const top = res.pts === res.max ? '，已是此指標最強信號' : '';
  return `${SIDE[side].name}：${hit?.state || ''}（${res.pts}/${res.max} 分${top}）。`;
}

function openModal(id) {
  const def = S.config.indicators.find(d => d.id === id);
  if (!def) return;
  const ind = S.latest.indicators[def.id];
  const rb = def.cbs ? S.sc.cbs.items[def.id] : null, rt = def.cts ? S.sc.cts.items[def.id] : null;
  const sides = def.cbs && def.cts ? '抄底 & 止盈' : def.cbs ? '抄底' : def.cts ? '止盈' : '';
  const badge = def.tier === 'info' ? '市場資訊・不計分' : def.tier === 'short' ? '短線盤勢・不計分' : def.tier === 'macro' ? '總體流動性・不計分' : def.tier === 'supply' ? '供給與大戶・不計分' : def.tier === 'aux' ? `輔助確認・${sides}` : `核心・${sides}`;
  const band = bandOf(def, ind);
  const src = S.latest.sources?.[def.source]?.name || def.source;
  let summary;
  if (noScore(def)) summary = band ? `目前判讀：${band.label}。此項用於盤勢判讀，不計入分數。` : '此項僅供參考，不計入任何分數。';
  else if (!rb?.pts && !rt?.pts) summary = '目前不在抄底或止盈的計分區間，屬中性，繼續觀察。';
  else if (rb?.pts) summary = rb.pts === rb.max ? '已觸發此指標的最強抄底信號。' : '已進入抄底計分區間，尚未達到此指標最強信號。';
  else summary = rt.pts === rt.max ? '已觸發此指標的最強止盈信號。' : '已進入止盈計分區間，尚未達到此指標最強信號。';
  modalBody.innerHTML = `
    <div class="m-head">
      <span class="badge">${badge}</span>
      <span class="sub">數據來源：${esc(src)}</span>
      <button class="m-close" id="mClose" aria-label="關閉">✕</button>
    </div>
    <h2 id="mTitle">${esc(def.name)}</h2>
    <p>${esc(def.principle)}</p>
    <h4>如何解讀</h4>
    <p>${esc(def.howto)}</p>
    ${def.cbs ? `<h4>抄底評分區間</h4>${tierRows('cbs', def, def.cbs, rb)}` : ''}
    ${def.cts ? `<h4>止盈評分區間</h4>${tierRows('cts', def, def.cts, rt)}` : ''}
    ${def.bands ? `<h4>判讀區間</h4><ul class="tiers">${def.bands.map((b, i, a) => `<li class="tier ${toneCls(b.tone) === 'sell' ? 'sell' : 'buy'} band-${toneCls(b.tone)} ${band === b ? 'cur' : ''}" style="--a:${b.tone === 'neutral' ? 0 : 0.6}"><b class="mono">${i === 0 ? `&lt; ${b.to}` : b.to == null ? `≥ ${a[i - 1].to}` : `${a[i - 1].to}–${b.to}`}${esc(def.bandUnit ?? def.unit ?? '')}</b><span class="rng"></span><span class="st">${esc(b.label)}</span>${band === b ? '<em>目前</em>' : ''}</li>`).join('')}</ul>` : ''}
    <section class="judge">
      <h4>當前數值判斷</h4>
      <div class="judge-v"><span class="mono">${fmtVal(def, ind)}</span>${ind?.fields?.p != null ? `<span class="pct">近 4 年百分位 ${ind.fields.p}%</span>` : ''}${ind?.detail ? `<span class="sub">${esc(ind.detail)}</span>` : ''}</div>
      <div class="judge-s">
        ${rb ? `<span class="chip buy ${rb.pts ? 'on' : ''}">抄底 <b>${rb.pts}</b>/${rb.max}</span>` : ''}
        ${rt ? `<span class="chip sell ${rt.pts ? 'on' : ''}">止盈 <b>${rt.pts}</b>/${rt.max}</span>` : ''}
      </div>
      <p>${summary}</p>
      <p class="sub">${verdict(def, 'cbs', def.cbs, rb)} ${verdict(def, 'cts', def.cts, rt)}</p>
      <div class="sub mono">數據日期：${esc(ind?.asOf || '—')}${ind?.age >= 2 ? `（來源延遲 ${ind.age} 天）` : ''}・抓取於 ${twTime(ind?.fetchedAt)}${ind?.ok === false ? '・數據過舊' : ''}</div>
    </section>
    ${def.id === 'etf_flow' ? etfCheckHtml() : ''}
    ${def.history?.length ? `<h4>歷史驗證</h4><ul class="hist">${def.history.map(h => `<li>${esc(h)}</li>`).join('')}</ul>` : ''}
    ${def.links?.length ? `<div class="m-links">查看圖表：${def.links.map(([n, u]) => `<a href="${esc(u)}" target="_blank" rel="noopener">${esc(n)}</a>`).join('・')}</div>` : ''}
  `;
  lastFocus = document.activeElement;
  modal.hidden = false;
  document.body.style.overflow = 'hidden';
  modal.querySelector('.modal').scrollTop = 0;
  document.getElementById('mClose').addEventListener('click', closeModal);
  document.getElementById('mClose').focus();
}
function closeModal() {
  modal.hidden = true;
  document.body.style.overflow = '';
  lastFocus?.focus?.();
}
modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) closeModal(); });
document.addEventListener('click', e => {
  const t = e.target.closest('[data-ind]');
  if (t && !e.target.closest('a')) openModal(t.dataset.ind);
});

// ---------- 儀表板 ----------
function scorePanel(side, s, label) {
  const levels = S.config.levels[side];
  const n = levels.length;
  const next = levels[s.level.index + 1];
  const days = s.level.index > 0 ? streak(S.rows, side, s.level.min) : 0;
  const d7 = S.dec?.deltas?.[side + '7'];
  const b = s.level.batch;
  return `<section class="score ${SIDE[side].cls}" aria-label="${label}">
    <div class="score-top">
      <div><div class="eyebrow">${label}</div><div class="big">${s.score}<small>/ ${s.max}</small></div>${d7 != null ? `<div class="delta mono">${d7 > 0 ? '▲' : d7 < 0 ? '▼' : '—'} ${Math.abs(d7)} 分・7 天</div>` : ''}</div>
      <span class="lvl">${esc(s.level.name)}</span>
    </div>
    <div class="action">${esc(s.level.action)}</div>
    <div>
      <div class="ladder">${levels.map((l, i) => `<div class="${i <= s.level.index && i > 0 ? 'on' : ''}" style="--o:${0.35 + 0.65 * (i / (n - 1))}"></div>`).join('')}</div>
      <div class="ladder-lab">${levels.map((l, i) => `<span class="${i === s.level.index ? 'cur' : ''}" title="${esc(l.name)}">${l.min}+</span>`).join('')}</div>
    </div>
    <div class="meta">
      ${next ? `<span>距離「${esc(next.name)}」還差 <b class="mono">${next.min - s.score}</b> 分</span>` : '<span>已達最高等級</span>'}
      ${days ? `<span>此等級以上已持續 <b class="mono">${days}</b> 天</span>` : ''}
    </div>
    ${b ? `<div class="batch"><b>${esc(b.label)}</b>・現貨${side === 'cbs' ? '提高' : '降'}到 ${b.target}%${b.btc ? `（買入部分 BTC ${b.btc}% / ETH ${b.eth}%）` : ''}${b.days > 1 ? `・分 ${b.days} 天` : ''}${b.exec ? `・${esc(b.exec)}` : b.limit ? `・限價 ${esc(b.limit)}` : ''}<br><span class="sub">${esc(b.trigger)}。${esc(b.note)}</span></div>` : ''}
    ${confirmRow(side, s)}
    ${s.extremes.length ? `<div class="extreme">極端${side === 'cbs' ? '底部' : '頂部'}信號：${s.extremes.map(x => esc(x.label)).join('、')}</div>` : ''}
  </section>`;
}

function confirmRow(side, s) {
  const c = s.confirm;
  if (!c.full) return '';
  if (c.pct == null) return `<div class="confirm"><div class="confirm-top"><span>輔助確認</span><span class="sub">尚無數據</span></div></div>`;
  return `<div class="confirm" title="${esc(c.band.note)}">
    <div class="confirm-top"><span>輔助確認 <b>${esc(c.band.name)}</b></span><span class="mono">${c.pts}/${c.max}・${c.pct}%</span></div>
    <div class="confirm-bar"><i style="width:${c.pct}%"></i></div>
    <div class="sub">${s.level.index >= 3 ? esc(c.band.note) : `${c.max < c.full ? `${(c.full - c.max) / 2 | 0} 項輔助指標暫無數據。` : ''}核心分數決定等級，輔助確認衡量其他指標是否同步。`}</div>
  </div>`;
}

function strip(def, ind) {
  if (def.type === 'state') {
    const v = ind?.value;
    return `<div class="state ${esc(v)}"><i></i>${esc(def.states[v] ?? '尚無數據')}</div>`;
  }
  const [mn, mx] = def.scale;
  const f = def.scaleField;
  if (def.bands && !def.cbs && !def.cts) {
    const posB = x => Math.max(0, Math.min(100, ((x - mn) / (mx - mn)) * 100));
    let from = mn;
    const segs = def.bands.map(b => { const to = b.to ?? mx; const seg = `<div class="bseg ${toneCls(b.tone)}" style="left:${posB(from)}%;width:${Math.max(0, posB(to) - posB(from))}%"></div>`; from = to; return seg; }).join('');
    const vb = def.bandField ? ind?.fields?.[def.bandField] : ind?.value;
    const hasB = vb != null && Number.isFinite(+vb);
    return `<div class="strip" role="img" aria-label="${esc(def.name)} 位置"><div class="track">${segs}</div>${hasB ? `<div class="dot" style="left:${posB(+vb)}%"></div>` : ''}</div><div class="strip-lab"><span>${mn}${esc(def.unit || '')}</span><span>${mx}${esc(def.unit || '')}</span></div>`;
  }
  const pos = x => Math.max(0, Math.min(100, ((x - mn) / (mx - mn)) * 100));
  let z = '', ticks = '';
  for (const side of ['cbs', 'cts']) for (const p of parts(def[side])) {
    if ((p.field || null) !== (f || null) || !p.tiers) continue;
    p.tiers.forEach(t => {
      z += p.dir === 'below' ? `<div class="zb" style="width:${pos(t.t)}%"></div>` : `<div class="zs" style="width:${100 - pos(t.t)}%"></div>`;
      ticks += `<div class="tick" style="left:${pos(t.t)}%"></div>`;
    });
  }
  const v = f ? ind?.fields?.[f] : ind?.value;
  const has = v != null && Number.isFinite(+v);
  const out = has && (+v < mn || +v > mx);
  return `<div class="strip" role="img" aria-label="${esc(def.scaleLabel || def.name)} 位置">
      <div class="track">${z}</div>${ticks}
      ${has ? `<div class="dot ${out ? 'out' : ''}" style="left:${pos(+v)}%"></div>` : ''}
    </div>
    <div class="strip-lab"><span>${mn}</span><span>${def.scaleLabel ? esc(def.scaleLabel) + '　' : ''}${def.cbs ? '← 底部' : ''}${def.cbs && def.cts ? '　' : ''}${def.cts ? '頂部 →' : ''}</span><span>${mx}</span></div>`;
}

function indCard(def) {
  const ind = S.latest.indicators[def.id];
  const b = def.cbs ? S.sc.cbs.items[def.id] : null, t = def.cts ? S.sc.cts.items[def.id] : null;
  const chip = (r, cls, lab) => r ? `<span class="chip ${cls} ${r.pts > 0 ? 'on' : ''} ${r.missing ? 'miss' : ''}">${lab} <b>${r.pts}</b>/${r.max}</span>` : '';
  const hot = b?.pts ? 'hot-buy' : t?.pts ? 'hot-sell' : '';
  const stale = ind && ind.ok === false;
  return `<article class="ind ${hot} ${def.tier || 'core'}" data-ind="${def.id}">
    <div class="ind-row1">
      <button class="ind-name" data-ind="${def.id}" aria-haspopup="dialog">${esc(def.name)}${CHEV}</button>
      <div class="chips">${noScore(def) ? (bandOf(def, ind) ? `<span class="chip band ${toneCls(bandOf(def, ind).tone)}">${esc(bandOf(def, ind).label)}</span>` : '<span class="chip">參考</span>') : chip(b, 'buy', '抄底') + chip(t, 'sell', '止盈')}</div>
    </div>
    ${def.type === 'state' ? '' : `<div class="ind-val"><span class="v">${fmtVal(def, ind)}</span>${ind?.fields?.p != null ? `<span class="pct" title="近 4 年百分位">4 年 ${Math.round(ind.fields.p)}%</span>` : ''}${ind?.fields?.oi != null ? `<span class="pct" title="未平倉合約（OI）">OI $${ind.fields.oi.toFixed(1)}B${ind.fields.oiDrop != null ? `（較一年高點 -${Math.round(ind.fields.oiDrop)}%）` : ''}</span>` : ''}${ind?.age >= 2 && ind?.asOf ? `<span class="pct lag" title="來源數據延遲，這是 ${esc(ind.asOf)} 的數值">至 ${shortDate(ind.asOf)}</span>` : ''}<span class="d">${esc(ind?.detail || '')}</span></div>`}
    ${strip(def, ind)}
    ${def.type === 'state' && ind?.detail ? `<div class="sub mono">${esc(ind.detail)}</div>` : ''}
    ${!ind ? '<div class="sub">新指標，第一次每日排程後取得數值</div>' : ''}
    ${stale && ind.value != null ? `<div class="stale">數據過舊（${esc(ind.asOf || '')}），暫以最後數值計分</div>` : stale ? '<div class="stale">暫無數據</div>' : ''}
  </article>`;
}

// 有訊號：核心／輔助有得分，其餘看判讀區間偏多或偏空，或落在近 4 年最低／最高 5%
function hasSignal(d) {
  const ind = S.latest.indicators?.[d.id]; if (!ind || ind.value == null) return false;
  if (S.sc.cbs.items[d.id]?.pts > 0 || S.sc.cts.items[d.id]?.pts > 0) return true;
  const p = ind.fields?.p; if (p != null && (p <= 5 || p >= 95)) return true;
  const b = noScore(d) ? bandOf(d, ind) : null; return !!b && toneCls(b.tone) !== 'neu';
}
function tierBlock(tier, title, sub, only = false) {
  const defs = S.config.indicators.filter(d => (d.tier || 'core') === tier && (!only || hasSignal(d)));
  if (!defs.length) return '';
  const groups = [...new Set(defs.map(d => d.group))];
  return `<section class="tier-block">
    <div class="tier-head"><h2>${esc(title)}</h2><span class="sub">${esc(sub)}</span></div>
    ${groups.map(g => `<section class="ind-group"><h3>${esc(g)}</h3><div class="inds">${defs.filter(d => d.group === g).map(indCard).join('')}</div></section>`).join('')}
  </section>`;
}

function targetText(t) {
  if (!t) return '目前沒有生效中的目標，維持現有倉位。';
  if (t.floor != null && t.cap != null) return `現貨維持在總資金的 ${t.floor}%–${t.cap}%`;
  if (t.cap != null) return `現貨不超過總資金的 ${t.cap}%`;
  if (t.floor != null) return `現貨至少佔總資金的 ${t.floor}%`;
  return '目前沒有生效中的目標，維持現有倉位。';
}

function introHint() {
  let seen = false; try { seen = localStorage.getItem('radar.intro') === '1'; } catch {}
  return seen ? '' : `<div class="intro" id="intro"><span>第一次使用？先看三分鐘的<a href="#guide">使用說明 →</a></span><button type="button" aria-label="不再顯示" onclick="try{localStorage.setItem('radar.intro','1')}catch(e){};this.parentNode.remove()">×</button></div>`;
}

// 可收合區塊：標題列就看得到摘要，展開狀態記在瀏覽器
function fold(id, title, summary, body, open = false) {
  if (!body) return '';
  let o = open; try { const v = localStorage.getItem('radar.fold.' + id); if (v != null) o = v === '1'; } catch {}
  return `<details class="fold" data-fold="${id}" ${o ? 'open' : ''}><summary><span class="fold-t">${title}</span><span class="fold-s">${summary}</span>${CHEV}</summary><div class="fold-b">${body}</div></details>`;
}
document.addEventListener('toggle', e => { const d = e.target; if (d.dataset?.fold) try { localStorage.setItem('radar.fold.' + d.dataset.fold, d.open ? '1' : '0'); } catch {} }, true);

// 新進場的人看今天成立中的條件：買入取最高一級的下限，減倉／趨勢保護取最低的上限
function newcomer() {
  const act = (S.sig?.items || []).filter(x => x.active);
  const buy = act.filter(x => x.side === 'buy').at(-1), cut = act.filter(x => x.side !== 'buy' && x.target != null).sort((a, b) => a.target - b.target)[0];
  return cut ? { pct: cut.target, pre: '最多', x: cut } : buy ? { pct: buy.target, pre: '至少', x: buy } : null;
}
function decisionCard() {
  const d = S.dec; if (!d) return '';
  const tone = { buy: 'buy', sell: 'sell', wait: 'wait', hold: 'hold' }[d.tone];
  const t = d.target || {}, last = d.position?.last, active = t.cap ?? t.floor;
  const spot = active ?? last?.target ?? S.config.position?.start ?? 30;
  const n = newcomer(), ps = S.ps;
  return `<section class="decision ${tone}" aria-label="今日操作建議">
    <div class="eyebrow">今日操作建議</div>
    <h2>${esc(d.title)}</h2>
    <div class="who">
      <div class="who-k"><span>一路跟單的人</span><b class="mono">${spot}%</b><span class="sub">現貨${t.cap != null ? '上限' : active != null ? '下限' : '維持'}・套利池 ${100 - spot}%</span></div>
      <div class="who-k alt"><span>現在才進場的人</span><b class="mono">${n ? `<small>${n.pre}</small>${n.pct}%` : '先觀望'}</b><span class="sub">${n ? `${esc(n.x.label.split('・')[0])}條件成立中` : '今天沒有成立中的條件'}</span></div>
    </div>
    ${ps ? `<div class="pos-cost"><span>持倉均價 <b class="mono">${usd(ps.avg)}</b></span><span>盈虧 <b class="mono ${pnlNow() >= 0 ? 'up-c' : 'dn-c'}">${pnlNow() > 0 ? '+' : ''}${pnlNow().toFixed(1)}%</b></span></div>` : ''}
    <a class="calc-link" href="#calc">換算我要買賣多少 →</a>
    ${fold('dec', '為什麼、各批次條件', '', decisionDetail(d))}
  </section>`;
}
const pnlNow = () => (S.latest.btcPrice / S.ps.avg - 1) * 100;
function decisionDetail(d) {
  const g = S.sig, act = (g?.items || []).filter(x => x.active);
  const via = x => x.via === 'index' ? '・機構資金路線' : x.via === 'extreme' ? '・極端信號' : '';
  const line = x => `<li class="sg-on ${SGS[x.side][1]}"><b>${esc(x.label)}</b><span class="sub">${esc(md(x.since))} 起・${usd(x.sincePrice)}${via(x)}</span><span class="sg-t">${SGS[x.side][2]} ${x.target}%</span></li>`;
  const cyc = (c, nm) => c ? `<p class="sg-cyc">本輪${nm}最高到 <b>${esc(c.label)}</b>（${esc(c.start)} 起，約 ${usd(c.price)}，目標 ${c.target}%）${c.active ? '，條件仍成立' : `，條件已在 ${esc(md(c.end))} 後結束`}。</p>` : '';
  const prog = (g?.items || []).filter(x => !x.active && x.side !== 'trend');
  return `<h4>一路跟單的人</h4>
    <p class="dec-action">${esc(d.action)}</p>
    ${d.notes.length ? `<ul class="dec-notes">${d.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}
    <p class="sub">從 ${esc(S.ps?.from || '2022')} 起照每一次訊號操作的結果，已買過的批次不重複。${resetHint(d)}均價與盈虧也依全部操作計算。</p>
    ${g ? `<h4>現在才進場的人</h4>
    <p class="sub">不管之前買過沒有，只看今天哪些條件成立，對照自己的倉位補到該比例。</p>
    ${act.length ? `<ul class="sg-list">${act.map(line).join('')}</ul>` : '<p class="sg-none">目前沒有成立中的進出場訊號。</p>'}
    ${g.recent.length ? `<p class="sub">近 30 天曾成立：${g.recent.map(e => `${esc(e.label)}（${esc(md(e.start))}–${esc(md(e.end))}${via({ via: e.via.includes('extreme') ? 'extreme' : '' })}）`).join('、')}</p>` : ''}
    ${cyc(g.cycleBuy, '抄底')}${cyc(g.cycleSell, '減倉')}
    <h4>其他批次的進度</h4>
    <ul class="sg-p">${prog.map(x => `<li><span class="dec-tag ${SGS[x.side][1]}">${esc(x.label)}</span><span>${x.progress.map(esc).join('；')}</span></li>`).join('')}</ul>
    <p class="sub">「較第一批再跌 20%／30%」要看個人進場價，不列在這裡。</p>` : ''}
    <p class="sub">依手冊分批規則自動判斷，僅供參考，不構成投資建議。</p>`;
}

// 進出場訊號：不分進場時間，只看今天各級條件是否成立（分享給其他人時，各自對照自己的倉位）
const SGS = { buy: ['抄底', 'buy', '現貨至少'], sell: ['減倉', 'sell', '現貨降到'], trend: ['趨勢保護', 'sell', '現貨上限'] };
const md = d => d ? d.slice(5).replace('-', '/') : '';
function signalHistory() {
  const g = S.sig; if (!g) return '';
  const eps = g.items.flatMap(x => x.episodes.map(e => ({ ...e, side: x.side, label: x.label, target: x.target }))).sort((a, b) => b.start.localeCompare(a.start));
  if (!eps.length) return '';
  return `<section class="panel">
    <div class="panel-head"><h3 style="font-size:16px">歷次進出場訊號</h3><span class="sub">每一段條件成立的期間（中斷 7 天內視為同一段）</span></div>
    <div class="tbl-wrap"><table class="ledger"><thead><tr><th>期間</th><th>訊號</th><th>開始時 BTC</th><th>目標現貨</th></tr></thead><tbody>
    ${eps.map(e => `<tr><td class="mono">${esc(e.start)}${e.end !== e.start ? ` – ${esc(e.end)}` : ''}${e.ongoing ? ' <b>成立中</b>' : ''}<div class="sub">${e.days} 天</div></td><td><span class="dec-tag ${SGS[e.side][1]}">${esc(e.label)}</span>${e.via.includes('index') ? '<div class="sub">機構資金路線</div>' : ''}${e.via.includes('extreme') ? '<div class="sub">極端信號</div>' : ''}</td><td class="mono">${usd(e.price)}</td><td class="mono"><b>${SGS[e.side][2]} ${e.target}%</b></td></tr>`).join('')}
    </tbody></table></div>
    <p class="sub">和「操作紀錄」的差別：操作紀錄是平台連續執行的結果（批次之間要間隔 7 天、同一批不重複）；這裡列出每一次條件成立，給不同時間進場的人參考。</p>
  </section>`;
}


function resetHint(d) {
  const t = [];
  if (d.target?.floor != null) t.push('週期指數連續 30 天 ≥ 50 後，抄底目標解除');
  if (d.target?.cap != null) t.push('週期指數連續 30 天 < 40 後，減倉上限解除');
  return t.length ? t.join('；') + '。' : '';
}

function sparkline(vals, w = 300, h = 56) {
  const pts = vals.map((v, i) => [i, v]).filter(p => p[1] != null);
  if (pts.length < 2) return '';
  const x = i => (i / (vals.length - 1)) * w, y = v => h - 4 - (v / 100) * (h - 8);
  const d = pts.map((p, k) => `${k ? 'L' : 'M'}${x(p[0]).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
  const last = pts.at(-1);
  const zones = (S.config.index?.zones || []).slice(1).map(z => `<line x1="0" x2="${w}" y1="${y(z.min)}" y2="${y(z.min)}" class="sp-grid"/>`).join('');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true">${zones}<path d="${d}" class="sp-line"/><circle cx="${x(last[0])}" cy="${y(last[1])}" r="3.5" class="sp-dot"/></svg>`;
}

function indexCard() {
  const v = S.latest.index, z = indexZone(S.config, v), d30 = S.dec?.deltas?.idx30, d7 = S.dec?.deltas?.idx7;
  const fmtD = x => x == null ? '—' : `${x > 0 ? '+' : ''}${x.toFixed(0)}`;
  const zones = S.config.index?.zones || [];
  const mini = (side, nm) => { const x = S.sc[side], q = S.dec?.deltas?.[side + '7'];
    return `<div class="mini ${SIDE[side].cls}"><span>${nm}</span><b class="mono">${x.score}<small>/${x.max}</small></b><span class="lvl">${esc(x.level.name)}</span><span class="sub mono">7 天 ${q > 0 ? '+' : ''}${q ?? '—'}</span></div>`; };
  const body = `${sparkline(S.rows.slice(-180).map(r => r.idx))}
    <p class="sub">12 項指標在近 4 年中的平均相對位置：0 是 4 年最低、100 是 4 年最高。線圖為近 180 天。${S.dec?.trend?.ma ? `50 週均線 ${usd(S.dec.trend.ma)}，價格${S.latest.btcPrice >= S.dec.trend.ma ? '高於' : '低於'} ${Math.abs((S.latest.btcPrice / S.dec.trend.ma - 1) * 100).toFixed(1)}%${S.dec.trend.armed ? '，趨勢保護待命中' : ''}。` : ''}</p>
    <div class="scores">${scorePanel('cbs', S.sc.cbs, '抄底 CBS')}${scorePanel('cts', S.sc.cts, '止盈 CTS')}</div>`;
  return `<section class="cindex" aria-label="週期位置與評分">
    <div class="ci-main"><div><span class="eyebrow">週期位置指數</span><div class="ci-num">${v == null ? '—' : Math.round(v)}<small>/ 100</small></div><b class="ci-zone">${esc(z?.name || '等待數據')}</b></div>
      <div class="ci-deltas mono"><span>7 天 <b>${fmtD(d7)}</b></span><span>30 天 <b>${fmtD(d30)}</b></span></div></div>
    <div class="ci-bar">${zones.map((zz, i) => `<span style="flex:${(zones[i + 1]?.min ?? 100) - zz.min}">${esc(zz.name)}</span>`).join('')}${v != null ? `<i style="left:${v}%"></i>` : ''}</div>
    <div class="minis">${mini('cbs', '抄底 CBS')}${mini('cts', '止盈 CTS')}</div>
    ${fold('score', '評分細節', '', body)}
  </section>`;
}

// ---------- 價格走勢：買賣點、持倉均價、50 週均線 ----------
let pxRange = '1y'; try { pxRange = localStorage.getItem('radar.px') || '1y'; } catch {}
const pxRows = () => pxRange === '1y' ? S.rows.slice(-366) : S.rows;
function priceCard() {
  if (S.rows.length < 30) return '';
  const from = pxRows()[0].date, L = (S.dec?.ledger || []).filter(l => l.date >= from);
  return `<section class="panel px" aria-label="價格走勢與操作點">
    <div class="panel-head"><h3>價格走勢與操作點</h3><div class="seg" role="tablist"><button role="tab" data-px="1y" aria-selected="${pxRange === '1y'}">近 1 年</button><button role="tab" data-px="all" aria-selected="${pxRange !== '1y'}">近 4 年</button></div></div>
    <div class="chart-box"><canvas id="cp" role="img" aria-label="BTC 價格走勢，標示系統買入與減倉點、持倉均價與 50 週均線"></canvas></div>
    ${L.length ? `<ol class="px-l">${L.map((l, i) => `<li class="${l.type}"><i>${i + 1}</i><span class="mono">${esc(pxRange === '1y' ? l.date.slice(2) : l.date)}</span><span>${esc(l.label.replace(/（.*）/, ''))}</span><b class="mono">${usd(l.price)}</b></li>`).join('')}</ol>` : '<p class="sub">這段期間沒有買賣。</p>'}
  </section>`;
}
function drawPrice() {
  const el = document.getElementById('cp'); if (!el || !window.Chart) return;
  const t = chartTheme(), R = pxRows(), from = R[0].date, L = (S.dec?.ledger || []).filter(l => l.date >= from);
  const at = new Map(R.map((r, i) => [r.date, i]));
  const marks = { id: 'marks', afterDatasetsDraw(c) { const { ctx, scales: { x, y } } = c; ctx.save(); ctx.font = `700 11px ${t.font}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; let px = -99, up = 0;
    L.forEach((l, i) => { const k = at.get(l.date); if (k == null) return; const X = x.getPixelForValue(k), Y = y.getPixelForValue(l.price), buy = l.type === 'buy';
      up = X - px < 18 ? up + 1 : 0; px = X; const yy = Math.max(10, Math.min(c.chartArea.bottom - 10, Y + (buy ? 1 : -1) * (18 + up * 19)));
      ctx.fillStyle = buy ? t.buy : t.sell; ctx.strokeStyle = ctx.fillStyle; ctx.beginPath(); ctx.moveTo(X, Y); ctx.lineTo(X, yy); ctx.stroke(); ctx.beginPath(); ctx.arc(X, Y, 3.5, 0, 7); ctx.fill(); ctx.beginPath(); ctx.arc(X, yy, 9, 0, 7); ctx.fill(); ctx.fillStyle = css('--surface'); ctx.fillText(i + 1, X, yy + .5); }); ctx.restore(); } };
  const line = (label, data, color, extra = {}) => ({ label, data, borderColor: color, backgroundColor: color, borderWidth: 1.8, pointRadius: 0, spanGaps: true, ...extra });
  S.charts.push(new Chart(el, { type: 'line', plugins: [marks],
    data: { labels: R.map(r => r.date), datasets: [line('BTC', R.map(r => r.price), t.accent), line('50 週均線', R.map(r => r.ma50w), t.muted, { borderWidth: 1.2 }), ...(S.ps ? [line('持倉均價（目前）', R.map(() => S.ps.avg), css('--ink'), { borderWidth: 1.2, borderDash: [5, 4] })] : [])] },
    options: { responsive: true, maintainAspectRatio: false, animation: false, layout: { padding: { right: 10 } }, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: t.muted, boxWidth: 12, boxHeight: 2, font: { family: t.font, size: 12 } } }, tooltip: { titleFont: { family: t.font }, bodyFont: { family: t.font }, callbacks: { label: c => `${c.dataset.label} ${usd(c.parsed.y)}`, afterBody: it => { const l = L.filter(l => l.date === it[0].label); return l.map(l => `${l.type === 'buy' ? '買入' : '減倉'}：${l.label}`); } } } },
      scales: { x: { grid: { display: false }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, maxRotation: 0, autoSkipPadding: 28, callback(v) { return this.getLabelForValue(v).slice(2, 7).replace('-', '/'); } } },
        y: { type: pxRange === '1y' ? 'linear' : 'logarithmic', suggestedMin: Math.min(...R.map(r => r.price)) * (pxRange === '1y' ? 0.65 : 0.6), grid: { color: t.line }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, maxTicksLimit: 6, callback: v => '$' + Math.round(v / 1000) + 'k' } } } } }));
}

const mUsd = v => v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : '$' + Math.round(v / 1e6) + 'M';
function liqCard() {
  const m = S.lm; if (!m || !m.buckets?.length) return '';
  const max = Math.max(...m.buckets.map(b => Math.max(b.long, b.short)), 1);
  const rows = m.buckets.filter(b => Math.abs(b.price / m.price - 1) <= 0.12);
  // 累計清算：從現價一路打到該價位，沿途所有清算區的合計
  const cum = new Map();
  { let a = 0; for (const b of m.buckets.filter(b => b.price >= m.price).sort((x, y) => x.price - y.price)) { a += b.short; cum.set(b.price, a); }
    let c = 0; for (const b of m.buckets.filter(b => b.price < m.price).sort((x, y) => y.price - x.price)) { c += b.long; cum.set(b.price, c); } }
  const cumTo = (side, pct) => { const tgt = m.price * (1 + pct / 100); let v = 0, px = null;
    for (const b of m.buckets) if (side === 'up' ? (b.price >= m.price && b.price <= tgt) : (b.price < m.price && b.price >= tgt)) { v += side === 'up' ? b.short : b.long; } return { v, px: tgt }; };
  const steps = [3, 5, 10];
  const milestones = `<div class="lq-cum"><div class="sub">打到該價位沿途累計可清算</div><table><thead><tr><th>幅度</th><th class="up">上漲・空單</th><th class="dn">下跌・多單</th></tr></thead><tbody>${steps.map(p => { const u = cumTo('up', p), d = cumTo('dn', -p);
    return `<tr><td class="mono">±${p}%</td><td class="mono"><span class="sub">${usd(u.px)}</span> ${mUsd(u.v)}</td><td class="mono"><span class="sub">${usd(d.px)}</span> ${mUsd(d.v)}</td></tr>`; }).join('')}</tbody></table></div>`;
  let priceRowDone = false;
  const bars = rows.map(b => {
    let line = '';
    if (!priceRowDone && b.price < m.price) { priceRowDone = true; line = `<div class="lq-now"><span class="mono">${usd(m.price)}</span><i></i><b>現價</b></div>`; }
    const above = b.price >= m.price, v = above ? b.short : b.long;
    const isTop = (above ? m.topShort : m.topLong).slice(0, 1).some(t => t.price === b.price);
    return line + `<div class="lq-row ${above ? 'up' : 'dn'} ${isTop ? 'top' : ''}" title="${usd(b.price)}：此價位 ${mUsd(v)}，從現價打到這裡累計 ${mUsd(cum.get(b.price) || 0)}"><span class="mono">${usd(b.price)}</span><i style="width:${(v / max * 100).toFixed(1)}%"></i><em class="mono">${v >= 1e6 ? mUsd(v) : ''}</em></div>`;
  }).join('') + (priceRowDone ? '' : `<div class="lq-now"><span class="mono">${usd(m.price)}</span><i></i><b>現價</b></div>`);
  const pick = (a, k) => [...a].filter(b => b[k] > 0).sort((x, y) => y[k] - x[k]).slice(0, 3);
  const tops = new Set([...pick(rows.filter(b => b.price >= m.price), 'short'), ...pick(rows.filter(b => b.price < m.price), 'long')]);
  const nowRow = `<div class="lq-now"><span class="mono">${usd(m.price)}</span><i></i><b>現價</b></div>`;
  const topRow = b => { const up = b.price >= m.price, v = up ? b.short : b.long; return `<div class="lq-row ${up ? 'up' : 'dn'}"><span class="mono">${usd(b.price)}</span><i style="width:${(v / max * 100).toFixed(1)}%"></i><em class="mono">${mUsd(v)}</em></div>`; };
  const topBars = rows.filter(b => tops.has(b) && b.price >= m.price).map(topRow).join('') + nowRow + rows.filter(b => tops.has(b) && b.price < m.price).map(topRow).join('');
  const u = m.near5.short, d = m.near5.long;
  const ratio = u && d ? Math.max(u, d) / Math.min(u, d) : null;
  const lean = !ratio || ratio < 1.3 ? '上下方清算量相近，短線方向不明顯。'
    : d > u ? `現價下方 5% 內的多單清算約為上方的 ${ratio.toFixed(1)} 倍，下方流動性較集中，短線向下掃單的風險較高。`
    : `現價上方 5% 內的空單清算約為下方的 ${ratio.toFixed(1)} 倍，上方流動性較集中，短線向上軋空的機率較高。`;
  const tS = m.topShort[0], tL = m.topLong[0];
  const daily = (m.daily || []).slice(-7);
  const dmax = Math.max(1, ...daily.map(x => Math.max(x.long, x.short)));
  return `<section class="panel lq" aria-label="清算地圖">
    <div class="panel-head"><h2 style="font-size:18px">清算地圖</h2><span class="sub">${m.method === 'coinalyze' ? `${esc((m.exchanges || []).join('、'))} 合計` : 'OKX BTC 永續'}・估算・${twTime(m.generatedAt)}</span></div>
    <div class="lq-sum">
      ${tS ? `<div class="lq-k up"><span>上方最大空單清算區</span><b class="mono">${usd(tS.price)}</b><span class="mono">+${tS.dist}%・此區約 ${mUsd(tS.usd)}</span><span class="lq-acc">打到這裡累計 <b class="mono">${mUsd(cum.get(tS.price) || tS.usd)}</b></span></div>` : ''}
      ${tL ? `<div class="lq-k dn"><span>下方最大多單清算區</span><b class="mono">${usd(tL.price)}</b><span class="mono">${tL.dist}%・此區約 ${mUsd(tL.usd)}</span><span class="lq-acc">打到這裡累計 <b class="mono">${mUsd(cum.get(tL.price) || tL.usd)}</b></span></div>` : ''}
    </div>
    <p class="lq-lean">${esc(lean)}<span class="sub">（±5% 內：上方空單 ${mUsd(u)}・下方多單 ${mUsd(d)}）</span></p>
    ${milestones}
    <div class="sub">最大的清算價位</div>
    <div class="lq-chart lq-top">${topBars}</div>
    <details class="lq-all"><summary>完整清算分布（${rows.length} 個價位）</summary><div class="lq-chart">${bars}</div></details>
    ${m.realized?.h24 ? `<div class="lq-real">
      <div class="sub">實際已發生的清算（各交易所合計）</div>
      <div class="lq-real-row"><span>近 24 小時</span><span class="mono">多單 <b class="dn">${mUsd(m.realized.h24.long)}</b>・空單 <b class="up">${mUsd(m.realized.h24.short)}</b></span></div>
      <div class="lq-real-row"><span>近 7 天</span><span class="mono">多單 <b class="dn">${mUsd(m.realized.d7.long)}</b>・空單 <b class="up">${mUsd(m.realized.d7.short)}</b></span></div>
      ${m.realized.top?.length ? `<div class="sub">近 7 天清算最集中的價位：${m.realized.top.slice(0, 3).map(t => `${usd(t.price)}（${mUsd(t.long + t.short)}）`).join('、')}</div>` : ''}
    </div>` : ''}
    ${daily.length ? `<div class="lq-daily"><div class="sub">全市場每日實際清算（BGeometrics，最新 ${esc(daily.at(-1).date)}）</div>
      ${daily.map(x => `<div class="lqd"><span class="mono">${shortDate(x.date)}</span><span class="lqd-bars"><i class="dn" style="width:${(x.long / dmax * 100).toFixed(1)}%"></i><i class="up" style="width:${(x.short / dmax * 100).toFixed(1)}%"></i></span><span class="mono sub">多 ${mUsd(x.long)}・空 ${mUsd(x.short)}</span></div>`).join('')}</div>` : ''}
    <details class="lq-all"><summary>估算方式與限制</summary><p class="sub">近 30 天${m.method === 'coinalyze' ? '各交易所' : ' OKX'}每小時新增的未平倉量視為新開倉，依主動買賣比例分配多空、依 5–100 倍常見槓桿推算爆倉價，價格掃過的部位視為已清算。所有清算熱力圖（包括 CoinGlass）都是類似的估算，交易所不會公開個別倉位；${m.method === 'coinalyze' ? '涵蓋上列主要交易所，' : '目前只涵蓋 OKX 一家，'}用來看相對分布。累計金額是把沿途各價位相加，實際清算常會連鎖觸發，也可能在途中被新倉位改變。屬盤勢輔助，不計分。數據來源：${m.method === 'coinalyze' ? '<a href="https://coinalyze.net" target="_blank" rel="noopener">Coinalyze</a>' : 'OKX'}。</p></details>
  </section>`;
}

// ---------- 今日變化：與上一筆定稿快照比較 ----------
function changes() {
  const prev = S.history.filter(h => h.date < S.latest.date && !h.legacy).at(-1);
  if (!prev) return { prev: null, list: [] };
  const L = [], defs = S.config.indicators;
  const push = (tone, text, w = 1) => L.push({ tone, text, w });
  const d = S.dec, pd = prev.decision;
  if (pd && d && pd.title !== d.title) push(d.tone, `操作建議改變：${pd.title} → ${d.title}`, 10);
  for (const [side, nm] of [['cbs', '抄底 CBS'], ['cts', '止盈 CTS']]) {
    const a = prev[side], b = S.sc[side].score;
    if (a != null && a !== b) push(side === 'cbs' ? (b > a ? 'buy' : 'neu') : (b > a ? 'sell' : 'neu'), `${nm} ${a} → ${b} 分${prev[side + 'Level'] !== S.sc[side].level.name ? `（${prev[side + 'Level']} → ${S.sc[side].level.name}）` : ''}`, 8);
  }
  if (prev.idx != null && S.latest.index != null && Math.abs(S.latest.index - prev.idx) >= 3) push(S.latest.index > prev.idx ? 'sell' : 'buy', `週期位置指數 ${Math.round(prev.idx)} → ${Math.round(S.latest.index)}`, 6);
  if (prev.btcPrice) { const c = (S.latest.btcPrice / prev.btcPrice - 1) * 100; if (Math.abs(c) >= 3) push(c > 0 ? 'sell' : 'buy', `BTC ${c > 0 ? '上漲' : '下跌'} ${Math.abs(c).toFixed(1)}%（${usd(prev.btcPrice)} → ${usd(S.latest.btcPrice)}）`, 7); }
  for (const def of defs) {
    const it = prev.items?.[def.id];
    if (it) for (const [k, side, nm] of [[0, 'cbs', '抄底'], [1, 'cts', '止盈']]) {
      const cur = S.sc[side].items[def.id]?.pts;
      if (it[k] != null && cur != null && it[k] !== cur) push(side === 'cbs' ? 'buy' : 'sell', `${def.name}：${nm}分 ${it[k]} → ${cur}`, 5);
    }
    if (def.bands && prev.values?.[def.id] != null) {
      const ind = S.latest.indicators[def.id];
      const pv = def.bandField ? null : { value: prev.values[def.id], fields: {} };
      const pb = pv ? bandOf(def, pv) : null, cb = bandOf(def, ind);
      if (pb && cb && pb.label !== cb.label) push(cb.tone, `${def.name}：${pb.label} → ${cb.label}（${fmtVal(def, ind)}）`, 4);
    }
    const pp = prev.pct?.[def.id], cp = S.latest.indicators[def.id]?.fields?.p;
    if (pp != null && cp != null) {
      if (cp <= 10 && pp > 10) push('buy', `${def.name} 進入近 4 年最低 10%（${Math.round(cp)}%）`, 5);
      if (cp >= 90 && pp < 90) push('sell', `${def.name} 進入近 4 年最高 10%（${Math.round(cp)}%）`, 5);
    }
  }
  L.sort((a, b) => b.w - a.w);
  return { prev, list: L };
}

function changesCard() {
  const { prev, list } = changes();
  const li = x => `<li class="${toneCls(x.tone)}">${esc(x.text)}</li>`;
  return `<section class="panel chg" aria-label="今日變化">
    <div class="panel-head"><h3>今日變化</h3><span class="sub">${prev ? `與 ${esc(prev.date)} 快照比較` : '首日快照，明天開始比較'}</span></div>
    ${!prev ? '' : list.length ? `<ul class="chg-list">${list.slice(0, 3).map(li).join('')}</ul>${list.length > 3 ? `<details class="chg-m"><summary>另外 ${list.length - 3} 項變化</summary><ul class="chg-list">${list.slice(3).map(li).join('')}</ul></details>` : ''}` : '<p class="chg-none">與上一個交易日相比沒有重大變化。</p>'}
  </section>`;
}

// ---------- 盤勢快照：最常看的短線數字 ----------
// 盤勢快照：固定 3 項＋清算區，另外每天自動挑出最值得注意的 5 項
const TILE_FIXED = ['fng', 'fundapr', 'etf_flow'];
function focusPicks(n = 5) {
  const prev = S.history.filter(h => h.date < S.latest.date && !h.legacy).at(-1);
  const out = [];
  for (const def of S.config.indicators) {
    if (TILE_FIXED.includes(def.id)) continue;
    const ind = S.latest.indicators?.[def.id];
    if (!ind || ind.value == null || ind.ok === false) continue;
    let score = 0; const why = [];
    const b = bandOf(def, ind);
    // 1) 判讀區間今天改變
    if (b && !def.bandField && prev?.values?.[def.id] != null) {
      const pv = +prev.values[def.id], pb = def.bands.find(x => x.to == null || pv < x.to);
      if (pb && pb.label !== b.label) { score += 100; why.push(`今日 ${pb.label} → ${b.label}`); }
    }
    // 2) 抄底或止盈分數改變
    const it = prev?.items?.[def.id];
    for (const [k, side, nm] of [[0, 'cbs', '抄底'], [1, 'cts', '止盈']]) {
      const cur = S.sc[side].items[def.id]?.pts;
      if (it && it[k] != null && cur != null && it[k] !== cur) { score += 60; why.push(`${nm}分 ${it[k]} → ${cur}`); }
      else if (cur > 0 && (def.tier || 'core') !== 'core') { score += 15 * cur; why.push(`${nm} ${cur} 分`); }
    }
    // 3) 近 4 年極端位置
    const pct = ind.fields?.p;
    if (pct != null) {
      if (pct <= 5 || pct >= 95) { score += 55; why.push(`近 4 年${pct <= 5 ? '最低' : '最高'} ${Math.max(1, Math.round(pct <= 5 ? pct : 100 - pct))}%`); }
      else if (pct <= 10 || pct >= 90) { score += 35; why.push(`近 4 年${pct <= 10 ? '最低' : '最高'} 10% 內`); }
    }
    // 4) 落在強烈的判讀區間
    if (b && b.tone !== 'neutral') score += /極|恐慌|大幅|過熱|擁擠|急|快速|大量/.test(b.label) ? 30 : 10;
    if (score <= 10) continue;
    const tierW = { core: 3, aux: 3, supply: 2, macro: 2, short: 2, info: 1 }[def.tier || 'core'] || 1;
    out.push({ def, ind, b, score: score + tierW, why: why[0] || (b ? b.label : '') });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, n);
}
function tile(def, ind, why) {
  const b = bandOf(def, ind);
  return `<button class="tile${why ? ' focus' : ''}" data-ind="${def.id}"><span class="t-name">${esc(def.name.replace(/（.*）/, ''))}</span><span class="t-val mono">${fmtVal(def, ind)}</span>${b ? `<span class="chip band ${toneCls(b.tone)}">${esc(b.label)}</span>` : ind?.fields?.p != null ? `<span class="chip">4 年 ${Math.round(ind.fields.p)}%</span>` : ''}${why ? `<span class="t-why">${esc(why)}</span>` : ''}</button>`;
}
function tilesCard(picks = focusPicks(5)) {
  const fixed = TILE_FIXED.map(id => S.config.indicators.find(d => d.id === id)).filter(Boolean);
  const m = S.lm;
  const lq = m?.topShort?.[0] && m?.topLong?.[0] ? `<button class="tile lqt" onclick="location.hash='#short'"><span class="t-name">最近清算區</span><span class="t-val mono">↑ ${usd(m.topShort[0].price)}</span><span class="t-sub mono">↓ ${usd(m.topLong[0].price)}</span><span class="chip band neu">${m.topShort[0].dist > -m.topLong[0].dist ? '下方較近' : '上方較近'}</span></button>` : '';
  return `<section class="panel" aria-label="盤勢快照">
    <div class="panel-head"><h3>盤勢快照</h3><a class="more" href="#short">看短線盤勢 →</a></div>
    <div class="tiles">${fixed.map(d => tile(d, S.latest.indicators[d.id])).join('')}${lq}</div>
    ${picks.length ? `<div class="tiles-head"><h4>今日焦點</h4><span class="sub">系統依區間變化、分數變動與極端位置自動挑選</span></div>
    <div class="tiles">${picks.map(x => tile(x.def, x.ind, x.why)).join('')}</div>` : ''}
  </section>`;
}

function viewOverview() {
  const prev = S.history.filter(h => h.date < S.latest.date).at(-1);
  const chg = prev ? (S.latest.btcPrice / prev.btcPrice - 1) * 100 : null;
  app.innerHTML = `
    <section class="pricebar">
      <div class="p">${usd(S.latest.btcPrice)}<small>BTC</small></div>
      ${chg != null ? `<span class="mono" style="color:${chg >= 0 ? 'var(--buy)' : 'var(--sell)'}">${chg >= 0 ? '+' : ''}${chg.toFixed(2)}%</span>` : ''}
      <span class="sub">更新於 ${twTime(S.latest.updatedAt || S.latest.snapshotAt)}${S.latest.pending && S.latest.updatedAt !== S.latest.snapshotAt ? '（盤中）' : ''}</span>
    </section>
    ${introHint()}
    <div class="ov-grid">
      <div class="ov-col">${decisionCard()}</div>
      <div class="ov-col">${indexCard()}${changesCard()}</div>
    </div>
    ${priceCard()}
    <div class="folds">${ovFolds()}</div>`;
  drawPrice();
  bindPx();
}
function bindPx() { app.querySelectorAll('[data-px]').forEach(b => b.addEventListener('click', () => { pxRange = b.dataset.px; try { localStorage.setItem('radar.px', pxRange); } catch {} killCharts(); app.querySelector('.px').outerHTML = priceCard(); bindPx(); drawPrice(); }));
}
// 總覽下半：每個主題一行摘要，點開看細節
function ovFolds() {
  const R = S.rg, C = S.cb?.combos || [], on = C.filter(c => c.active), N = S.jn?.news || [];
  const wm = windOf(['netliq', 'tga', 'realrate', 'dxy', 'nasdaq']), wp = windOf(['ex_reserve', 'ex_netflow', 'treasury', 'strategy', 'etf_flow', 'whale']);
  const picks = focusPicks(5), fg = S.latest.indicators?.fng;
  return [
    R?.regime ? fold('regime', '行情狀態', `${esc(R.regime.name)}${R.warnings?.length ? `・<span class="fold-w">⚠ ${R.warnings.length} 項觀察</span>` : ''}`, regimePanel()) : '',
    C.length || wm.n ? fold('ctx', '組合信號與外部環境', `組合 ${on.length}/${C.length}・流動性${wm.label}・籌碼${wp.label}`, contextCard()) : '',
    fold('tiles', '盤勢快照', `${fg?.value != null ? `恐懼貪婪 ${esc(fg.value)}・` : ''}今日焦點 ${picks.length} 項`, tilesCard(picks)),
    N.length ? fold('news', '重大新聞', esc(N[0].title), newsCard(true)) : '',
  ].join('');
}

// ---------- 指標頁：分類篩選 ----------
const TIERS = [['core', '核心', '依抄底策略手冊計分，決定 CBS / CTS 等級'], ['aux', '輔助確認', '不改變等級，用來確認信號強弱'], ['short', '短線盤勢', '衍生品、期權與現貨買盤，不計分'], ['macro', '總體流動性', '美元流動性、利率與美股，判斷順風或逆風，不計分'], ['supply', '供給與大戶', '交易所籌碼與機構、國家持倉，不計分'], ['info', '市場資訊', '僅供參考，不計分']];
function viewIndicators() {
  let f = 'all'; try { f = localStorage.getItem('radar.tier') || 'all'; } catch {}
  let only = false; try { only = localStorage.getItem('radar.only') === '1'; } catch {}
  const counts = Object.fromEntries(TIERS.map(([t]) => [t, S.config.indicators.filter(d => (d.tier || 'core') === t).length]));
  app.innerHTML = `
    <div class="panel-head"><h2>指標</h2><span class="sub">先看組合信號，再看單一指標；點任一指標可看原理、評分區間與目前判斷</span></div>
    ${combosPanel()}
    <div class="seg filt" role="tablist">${[['all', '全部', S.config.indicators.length], ...TIERS.map(([t, n]) => [t, n, counts[t]])].map(([t, n, k]) => `<button role="tab" data-t="${t}" aria-selected="${f === t}">${n}<span class="cnt">${k}</span></button>`).join('')}</div>
    <label class="only"><input type="checkbox" id="onlySig" ${only ? 'checked' : ''}><span>只看有訊號的（${S.config.indicators.filter(hasSignal).length} 項）</span></label>
    <div id="indList"></div>`;
  const draw = t => {
    document.getElementById('indList').innerHTML = TIERS.filter(([x]) => t === 'all' || x === t).map(([x, n, sub]) => tierBlock(x, n, sub, only)).join('') || '<p class="sub">這個分類目前沒有出現訊號的指標。</p>';
    app.querySelectorAll('.filt button').forEach(b => b.setAttribute('aria-selected', b.dataset.t === t));
  };
  app.querySelectorAll('.filt button').forEach(b => b.addEventListener('click', () => { try { localStorage.setItem('radar.tier', b.dataset.t); } catch {} f = b.dataset.t; draw(f); }));
  document.getElementById('onlySig').addEventListener('change', e => { only = e.target.checked; try { localStorage.setItem('radar.only', only ? '1' : '0'); } catch {} draw(f); });
  draw(f);
}

// ---------- 短線盤勢頁 ----------
function arbCard() {
  const a = S.latest.arb; if (!a) return '';
  const V = a.venues || [];
  const max = Math.max(10, ...V.map(v => v.apr));
  const isBest = v => a.best && v.kind === a.best.kind && v.venue === a.best.venue && (v.days ?? null) === (a.best.days ?? null);
  const row = v => `<div class="arb-row ${isBest(v) ? 'best' : ''} ${v.apr < 0 ? 'neg' : ''}"><span>${esc(v.venue)}${v.kind === 'basis' ? `・${v.days} 天` : ''}${v.note ? `<em>${esc(v.note)}</em>` : ''}</span><b class="mono">${v.apr.toFixed(1)}%${v.apr30 != null ? `<small>30 天 ${v.apr30.toFixed(1)}%</small>` : ''}</b><i style="width:${Math.max(2, Math.min(100, Math.abs(v.apr) / max * 100))}%"></i></div>`;
  const grp = (kind, title, sub) => { const g = V.filter(v => v.kind === kind); return g.length ? `<div class="arb-grp"><h4>${title}<span>${sub}</span></h4>${g.map(row).join('')}</div>` : ''; };
  const legacy = !V.length ? `${a.funding != null ? row({ kind: 'funding', venue: 'OKX', apr: a.funding }) : ''}${a.basis != null ? row({ kind: 'basis', venue: 'Deribit', days: a.basisDays, apr: a.basis }) : ''}` : '';
  const curve = (a.curve || []).length > 2 ? `<details class="arb-curve"><summary>全部到期日期貨價差（${a.curve.length} 檔）</summary><div class="tbl-wrap"><table><thead><tr><th>合約</th><th>天數</th><th>年化</th></tr></thead><tbody>${a.curve.map(c => `<tr><td>${esc(c.contract || c.venue)}</td><td class="mono">${c.days}</td><td class="mono">${c.apr.toFixed(1)}%</td></tr>`).join('')}</tbody></table></div></details>` : '';
  return `<section class="panel arb" aria-label="套利池建議">
    <div class="panel-head"><h3>套利池建議</h3><span class="sub">各平台年化收益${a.fundingMedian != null ? `・資金費率中位數 ${a.fundingMedian.toFixed(1)}%` : ''}</span></div>
    <p class="arb-adv">${esc(a.advice)}</p>
    ${legacy}
    <div class="arb-cols">
      ${grp('funding', '資金費率套利', '做多現貨＋做空永續・近 7 天平均')}
      <div>
        ${grp('basis', '期現套利', '買現貨＋賣到期期貨・最接近 90 天')}
        ${grp('lend', '穩定幣借貸', '收益下限參考')}
      </div>
    </div>
    ${curve}
    <p class="sub">資金費率會隨時變動，期現價差在買入時鎖定到期收益。未扣交易成本、保證金占用與平台風險；Binance、Bybit 經 Coinalyze 取得。</p>
  </section>`;
}
function viewShort() {
  const by = ids => ids.map(id => S.config.indicators.find(d => d.id === id)).filter(Boolean).map(indCard).join('');
  app.innerHTML = `
    <div class="panel-head"><h2>短線盤勢</h2><span class="sub">1–2 週的市場情緒與槓桿狀態，不計入週期評分</span></div>
    ${liqCard()}
    ${arbCard()}
    <section class="ind-group"><h3>衍生品與槓桿</h3><div class="inds">${by(['fundapr', 'basis', 'liq', 'lsr', 'funding'])}</div></section>
    <section class="ind-group"><h3>期權</h3><div class="inds">${by(['dvol', 'skew', 'pcr'])}</div></section>
    <section class="ind-group"><h3>現貨買盤與資金</h3><div class="inds">${by(['cbprem', 'etf_flow', 'stable30', 'fng'])}</div></section>`;
}

// ---------- 組合信號 ----------
const sgn = v => v == null ? '—' : `${v > 0 ? '+' : ''}${v}%`;
function comboCard(c) {
  const st = c.stats || {};
  return `<details class="combo ${c.active ? 'on' : ''}">
    <summary class="combo-h"><b>${esc(c.name)}</b><span class="combo-q mono">90 天 ${sgn(st.avg90)}</span>${c.active ? '<span class="chip band buy">成立中</span>' : `<span class="chip">${c.met}/${c.total} 條件</span>`}${CHEV}</summary>
    <div class="combo-b"><p class="sub">${esc(c.idea)}</p>
    <ul class="combo-c">${c.conds.map(k => `<li class="${k.met ? 'ok' : ''}"><span>${k.met ? '✓' : '○'}</span>${esc(k.label)}<b class="mono">${esc(k.value)}</b></li>`).join('')}</ul>
    <div class="combo-s"><span>歷史 ${st.events} 次</span><span>30 天平均 <b class="mono">${sgn(st.avg30)}</b></span><span>90 天平均 <b class="mono">${sgn(st.avg90)}</b>${st.up90 != null ? `（${st.up90}% 上漲）` : ''}</span><span>30 天內最大跌幅：平均 <b class="mono">${sgn(st.mae30)}</b>・最差 <b class="mono">${sgn(st.worst30)}</b></span></div>
    ${st.small ? `<p class="sub">⚠ 只有 ${st.events} 次樣本，僅供參考，不能當風險上限。</p>` : ''}
    ${c.current ? `<div class="combo-s"><span>這一波從 ${esc(c.current.date.slice(5))} 開始・第 ${c.current.days} 天・$${(c.current.price / 1000).toFixed(1)}k${c.since && c.since !== c.current.date ? `（中間曾中斷，最近一次 ${esc(c.since.slice(5))} 起）` : ''}</span><span>目前 <b class="mono">${sgn(c.current.ret)}</b></span><span>期間最大跌幅 <b class="mono">${sgn(c.current.maxDD)}</b></span></div>` : ''}
    ${c.events?.length ? `<div class="combo-e">${c.events.map(e => `<span class="mono">${esc(e.date)} $${(e.price / 1000).toFixed(0)}k → 30 天 ${sgn(e.r30)}・90 天 ${sgn(e.r90)}</span>`).join('')}</div>` : ''}</div>
  </details>`;
}
function combosPanel() {
  const C = S.cb; if (!C?.combos?.length) return '';
  return `<section class="panel" id="combos"><div class="panel-head"><h3 style="font-size:16px">組合信號</h3><span class="sub">${C.combos.filter(c => c.active).length} / ${C.combos.length} 成立・只作參考，不計分</span></div>
    <div class="combos">${C.combos.map(comboCard).join('')}</div>
    <details class="lq-all"><summary>統計方式與限制</summary><p class="sub">多個指標同時成立時，比單一指標更少假信號。統計期間 ${esc(C.from)} 起（每天只用當時拿得到的數據）。所有日子的平均：30 天 ${sgn(C.base.avg30)}、90 天 ${sgn(C.base.avg90)}。每個組合只發生 2–6 次，屬單一週期的參考。抄底類組合適合看 90 天，30 天內常再探底。${esc(C.note || '')}</p></details></section>`;
}
// ---------- 行情狀態與指標選用（2026-12-06 起，群組投票驗證中） ----------
function regimePanel() {
  const R = S.rg; if (!R?.regime) return '';
  const vt = x => x === '偏多' ? 'buy' : x === '偏空' ? 'sell' : 'neu';
  const st = x => /空頭|緊張|恐慌|走強|流出|升溫/.test(x) ? 'sell' : /多頭|走弱|流入/.test(x) ? 'buy' : '';
  return `<section class="panel regime"><div class="panel-head"><h3 style="font-size:16px">行情狀態：${esc(R.regime.name)}</h3><span class="sub">${esc(R.regime.summary)}</span></div>
    <div class="ctx-row">${Object.values(R.dims).map(d => `<div class="ctx-k ${st(d.state)}"><span class="sub">${esc(d.label)}</span><b>${esc(d.state)}</b><span class="sub">${esc(d.detail)}</span></div>`).join('')}</div>
    <div class="rg-cols">
      <div><b>這個行情優先看</b><ul>${R.regime.focus.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
      <div><b>降低權重</b><ul>${R.regime.downweight.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>
    </div>
    <p class="sub"><b>信心加分的條件：</b>${esc(R.regime.confirm)}</p>
    ${(R.warnings || []).map(w => `<div class="notice" style="margin:8px 0">⚠ ${esc(w)}</div>`).join('')}
    <details><summary>8 個獨立群組：偏多 ${R.count.bull}・偏空 ${R.count.bear}・中性 ${R.count.neutral}（驗證中）</summary>
      <ul class="rg-groups">${R.groups.map(g => `<li><span class="chip band ${vt(g.vote)}">${esc(g.vote)}</span><div><b>${esc(g.name)}</b><span class="sub">${esc(g.text)}</span><span class="sub">成員：${esc(g.members)}</span></div></li>`).join('')}</ul>
      <p class="sub">同一群組裡的指標高度相關，只算一票。群組投票每天記錄，累積約 8 週後用實際走勢驗證，通過前不影響評分與倉位。</p>
    </details>
    ${R.relations?.length ? `<details><summary>BTC 與各市場的連動（週報酬相關）</summary><div class="combo-e">${R.relations.map(x => `<span class="mono">${esc(x.name)}：最近 13 週 ${x.recent13w ?? '—'}・之前 52 週 ${x.prior52w ?? '—'}</span>`).join('')}</div></details>` : ''}
  </section>`;
}
function anomalyPanel() {
  const A = S.an; if (!A || (!A.events?.length && !A.cases?.length)) return '';
  // 同一指標連續多天失靈合併成一段
  const seg = []; for (const e of [...(A.events || [])].sort((a, b) => a.date < b.date ? -1 : 1)) {
    const k = e.type + '|' + (e.id || e.name), l = seg.findLast?.(x => x.k === k) ?? [...seg].reverse().find(x => x.k === k);
    if (l && (Date.parse(e.date) - Date.parse(l.to)) / 864e5 <= 3) { l.to = e.date; l.n++; l.last = e; } else seg.push({ k, from: e.date, to: e.date, n: 1, first: e, last: e }); }
  seg.sort((a, b) => a.to < b.to ? 1 : -1);
  const sg1 = x => `<li><span class="chip band ${x.first.type === '關係反轉' ? 'warn' : 'sell'}">${esc(x.first.type)}</span><div><b>${esc(x.first.name)}${x.n > 1 ? `（${esc(x.from.slice(5))}～${esc(x.to.slice(5))}，${x.n} 天）` : `（${esc(x.from.slice(5))}）`}</b><span class="sub">${esc(x.last.text)}</span></div></li>`;
  return `<section class="panel"><div class="panel-head"><h3 style="font-size:16px">指標異常紀錄</h3><span class="sub">信號失靈：偏多／偏空區間出現後 7 天走勢相反且超過 1 倍預期波動；關係反轉：與各市場的連動正負號翻轉</span></div>
    ${(A.cases || []).map(c => `<article class="combo"><div class="combo-h"><b>${esc(c.title)}</b><span class="chip">案例</span></div><p class="sub">${esc(c.summary)}</p>
      <div class="combo-s"><span>撐住：${esc(c.held.join('、'))}</span></div><div class="combo-s"><span>失靈：${esc(c.failed.join('、'))}</span></div><div class="combo-s"><span>關係變化：${esc(c.relations.join('、'))}</span></div><p class="sub"><b>教訓：</b>${esc(c.lesson)}</p></article>`).join('')}
    <ul class="rg-groups">${seg.slice(0, 5).map(sg1).join('')}</ul>${seg.length > 5 ? `<details class="lq-all"><summary>更早的 ${Math.min(15, seg.length - 5)} 筆</summary><ul class="rg-groups">${seg.slice(5, 20).map(sg1).join('')}</ul></details>` : ''}
  </section>`;
}
// 總覽：組合信號與外部環境的一列摘要
function contextCard() {
  const C = S.cb?.combos || [];
  const on = C.filter(c => c.active);
  const wm = windOf(['netliq', 'tga', 'realrate', 'dxy', 'nasdaq']), wp = windOf(['ex_reserve', 'ex_netflow', 'treasury', 'strategy', 'etf_flow', 'whale']);
  if (!C.length && !wm.n) return '';
  return `<section class="panel ctx"><div class="ctx-row">
    <a class="ctx-k" href="#indicators"><span class="sub">組合信號</span><b>${on.length} / ${C.length} 成立</b><span class="sub">${on.length ? on.map(c => esc(c.name)).join('、') : '目前沒有組合成立'}</span></a>
    <a class="ctx-k ${wm.tone}" href="#macro"><span class="sub">總體流動性</span><b>${wm.label}</b><span class="sub">順風 ${wm.up}・逆風 ${wm.dn}</span></a>
    <a class="ctx-k ${wp.tone}" href="#macro"><span class="sub">供給與大戶</span><b>${wp.label}</b><span class="sub">偏多 ${wp.up}・偏空 ${wp.dn}</span></a>
  </div></section>`;
}

// ---------- 重大新聞（每日日報整理） ----------
function newsCard(compact = false) {
  const N = S.jn?.news; if (!N?.length) return '';
  const tone = t => t === '偏多' ? 'buy' : t === '偏空' ? 'sell' : 'neu';
  return `<section class="panel news"><div class="panel-head"><h3 style="font-size:16px">重大新聞與監管</h3><span class="sub">${esc(S.jn.date)} 日報整理${S.jn.report ? `・<a href="${esc(S.jn.report)}" target="_blank" rel="noopener">看日報</a>` : ''}</span></div>
    <ul class="news-list">${N.slice(0, compact ? 3 : 8).map(n => `<li><span class="chip band ${tone(n.impact)}">${esc(n.impact || '中性')}</span><div><b>${n.url ? `<a href="${esc(n.url)}" target="_blank" rel="noopener">${esc(n.title)}</a>` : esc(n.title)}</b>${n.note ? `<span class="sub">${esc(n.note)}</span>` : ''}${n.source ? `<span class="sub">— ${esc(n.source)}</span>` : ''}</div></li>`).join('')}</ul></section>`;
}

// ---------- 總經與籌碼 ----------
function windOf(ids) {
  let up = 0, dn = 0, n = 0; const why = [];
  for (const id of ids) {
    const def = S.config.indicators.find(d => d.id === id), ind = S.latest.indicators?.[id];
    if (!def || !ind || ind.value == null || !ind.ok) continue;
    if (ind.fields?.guard) continue; // 交易所數據異常值保護期間（數據待確認）不計入
    const b = bandOf(def, ind); if (!b) continue; n++;
    if (b.tone === 'buy') { up++; why.push(['buy', `${def.name}：${b.label}`]); }
    else if (b.tone === 'sell' || b.tone === 'warn') { dn++; why.push(['sell', `${def.name}：${b.label}`]); }
  }
  const score = up - dn;
  const label = !n ? '數據不足' : score >= 2 ? '順風' : score === 1 ? '偏順風' : score === 0 ? '中性' : score === -1 ? '偏逆風' : '逆風';
  const tone = !n ? 'neu' : score > 0 ? 'buy' : score < 0 ? 'sell' : 'neu';
  return { label, tone, up, dn, n, why };
}
function eventsCard(n = 5) {
  const E = (S.latest.events || []).slice(0, n); if (!E.length) return '';
  const tw = iso => new Date(iso).toLocaleString('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const days = iso => Math.ceil((Date.parse(iso) - Date.now()) / 864e5);
  return `<section class="panel"><div class="panel-head"><h3 style="font-size:16px">近期重要事件</h3><span class="sub">台灣時間</span></div>
    <ul class="ev-list">${E.map(e => { const d = days(e.at); return `<li class="ev ${e.type === 'FOMC' ? 'hot' : ''}"><span class="ev-t mono">${esc(tw(e.at))}</span><span class="ev-n">${esc(e.name)}</span><span class="ev-d sub">${d <= 0 ? '今天' : d === 1 ? '明天' : `${d} 天後`}</span></li>`; }).join('')}</ul>
    <p class="sub">FOMC 利率決議、CPI 與非農就業報告公布前後，BTC 波動通常放大；日報會提前提醒。</p></section>`;
}
function viewMacro() {
  const by = ids => ids.map(id => S.config.indicators.find(d => d.id === id)).filter(Boolean).map(indCard).join('');
  const M = ['netliq', 'tga', 'realrate', 'dxy', 'nasdaq'], P = ['ex_reserve', 'ex_netflow', 'treasury', 'strategy', 'etf_flow', 'whale'];
  const wm = windOf(M), wp = windOf(P);
  const box = (t, w, sub) => `<div class="wind ${w.tone}"><span class="sub">${t}</span><b>${w.label}</b><span class="sub">${sub}</span>${w.why.length ? `<ul>${w.why.map(([c, x]) => `<li class="${c}">${esc(x)}</li>`).join('')}</ul>` : ''}</div>`;
  app.innerHTML = `
    <div class="panel-head"><h2>總經與籌碼</h2><span class="sub">外部環境與供給面，不計入週期評分，用來判斷順風或逆風</span></div>
    <section class="panel"><div class="wind-grid">
      ${box('總體流動性', wm, `${wm.n} 項有判讀・順風 ${wm.up}・逆風 ${wm.dn}`)}
      ${box('供給與大戶', wp, `${wp.n} 項有判讀・偏多 ${wp.up}・偏空 ${wp.dn}`)}
    </div><p class="sub">綜合判讀＝偏多項目數減偏空項目數，僅作背景參考；週期倉位仍以 CBS、CTS 與抄底規則為準。</p></section>
    ${newsCard()}
    ${eventsCard()}
    <section class="ind-group"><h3>總體流動性</h3><div class="inds">${by(M)}</div></section>
    <section class="ind-group"><h3>供給與大戶</h3><div class="inds">${by(P)}</div></section>`;
}

// ---------- 判斷檢討 ----------
function reviewCard() {
  const R = S.rv; if (!R) return '';
  const J = R.journal || {}, sys = R.system;
  const mark = j => {
    const st = j.status || (!j.matured ? '進行中' : j.hit ? '成功' : '失誤');
    const cls = st === '成功' ? 'up-c' : st === '失誤' ? 'dn-c' : '';
    const when = j.resolvedAt && (st === '成功' || st === '失誤') ? `<span class="sub">（${j.daysToResolve ? '第 ' + j.daysToResolve + ' 天' : '當天'}）</span>` : '';
    return st === '進行中' ? `<span class="sub">${j.lastDay ? '最後一天・今天收盤後結算' : `追蹤中・到 ${esc((j.endDate || '').slice(5))}`}</span>` : `<b class="${cls}">${esc(st)}</b>${when}`;
  };
  const money = v => v != null ? '$' + Math.round(v).toLocaleString('en-US') : '—';
  const pct = v => v != null ? (v > 0 ? '+' : '') + v + '%' : '—';
  const lv = j => { const i = j.invalidation || {}; return `${j.target != null ? '目標 ' + money(j.target) : ''}${j.target != null && (i.above || i.below) ? '<br>' : ''}${i.above || i.below ? '失效 ' + [i.above && '↑' + money(i.above), i.below && '↓' + money(i.below)].filter(Boolean).join(' ') : ''}` || '—'; };
  const O = J.outcomes || {};
  const biasCls = b => b === '偏多' ? 'buy' : b === '偏空' ? 'sell' : 'neu';
  const sig = (R.signals || []).filter(x => x.n >= 3).sort((a, b) => b.n - a.n).slice(0, 12);
  return `<section class="panel rv">
    <div class="panel-head"><h3 style="font-size:16px">判斷檢討</h3><span class="sub">每天追蹤日報判斷，看價格先碰到目標價還是失效價；每週盤點一整週的判斷，整理修正提案，經你同意才改動</span></div>
    <div class="rv-k">
      <div><span class="sub">日報判斷命中率</span><b class="mono">${J.hitRate != null ? J.hitRate + '%' : '—'}</b><span class="sub">成功 ${O['成功'] ?? 0}・失誤 ${O['失誤'] ?? 0}・未達 ${O['未達'] ?? 0}・追蹤中 ${O['進行中'] ?? 0}</span></div>
      <div><span class="sub">平均最大有利／不利</span><b class="mono">${J.avgMfe != null ? '+' + J.avgMfe + '%' : '—'} / ${J.avgMae != null ? '−' + J.avgMae + '%' : '—'}</b><span class="sub">已結算的偏多／偏空判斷</span></div>
      <div><span class="sub">失效條件被觸發</span><b class="mono">${J.invalidatedRate != null ? J.invalidatedRate + '%' : '—'}</b><span class="sub">越低代表停損位設得合理</span></div>
      ${sys ? `<div><span class="sub">系統目前回撤</span><b class="mono">${sys.drawdownNow}%</b><span class="sub">回測最大 ${sys.maxDrawdown}%（${esc(sys.maxDrawdownAt)}）</span></div>
      <div><span class="sub">回測現貨比例</span><b class="mono">${sys.spotWeight}%</b><span class="sub">依目前規則重算</span></div>` : ''}
      ${S.ps ? `<div><span class="sub">指標持倉均價／盈虧</span><b class="mono">$${S.ps.avg.toLocaleString('en-US')} / ${S.ps.pnl > 0 ? '+' : ''}${S.ps.pnl}%</b><span class="sub">${esc(S.ps.from)} 起全部操作・資金 ${S.ps.multiple} 倍</span></div>` : ''}
    </div>
    ${J.recent?.length ? `<h4>最近的判斷</h4><div class="tbl-wrap"><table><thead><tr><th>日期</th><th>短線偏向</th><th>信心</th><th>當時價格</th><th>期限</th><th>目標／失效</th><th>最大有利／不利</th><th>目前／到期漲跌</th><th>結果</th></tr></thead><tbody>
      ${J.recent.map(j => `<tr><td class="mono">${esc(j.date.slice(5))}</td><td><span class="chip band ${biasCls(j.bias)}">${esc(j.bias)}</span></td><td>${esc(j.confidence || '')}</td><td class="mono">${money(j.price)}</td><td class="mono">${j.horizonDays ?? R.horizonDays} 天</td><td class="mono">${lv(j)}</td><td class="mono">${j.mfe != null ? '+' + j.mfe + '%' : '—'} / ${j.mae != null ? '−' + j.mae + '%' : '—'}</td><td class="mono">${pct(j.ret7)}</td><td>${mark(j)}${j.invalidated && j.status !== '失誤' ? ' <span class="sub">之後碰到失效價</span>' : ''}</td></tr>`).join('')}</tbody></table></div>
      <details class="lq-all"><summary>怎麼判定成功與失誤</summary><p class="sub">用每日 K 線最高／最低價逐日檢查。偏多／偏空先碰到目標價＝成功、先碰到失效價＝失誤，期限內都沒碰到＝未達；中性在期限內沒碰到上下失效價＝成功。判斷當天只看日報快照之後的 1 小時 K（排除下判斷前已發生的高低點）。同一天兩邊都碰到無法分辨先後，不計入命中率。期限由每天的日報依判斷內容決定。</p></details>` : '<p class="sub">日報判斷從明天起開始記錄。</p>'}
    ${J.byIndicator?.length ? `<h4>被引用的指標</h4><p class="sub">${J.byIndicator.slice(0, 8).map(x => `${esc(x.name)} ${x.n} 次・命中 ${x.hitRate ?? '—'}%`).join('；')}</p>` : ''}
    ${sig.length ? `<details class="lq-all"><summary>指標判讀區間之後 ${R.horizonDays} 天的表現</summary><div class="tbl-wrap"><table><thead><tr><th>指標</th><th>判讀區間</th><th>天數</th><th>平均漲跌</th><th>上漲比例</th></tr></thead><tbody>
      ${sig.map(x => `<tr><td>${esc(x.name)}</td><td><span class="chip band ${toneCls(x.tone)}">${esc(x.band)}</span></td><td class="mono">${x.n}</td><td class="mono">${x.avg7 > 0 ? '+' : ''}${x.avg7}%</td><td class="mono">${x.up7}%</td></tr>`).join('')}</tbody></table></div>
      <p class="sub">樣本從每日快照累積，天數少時只代表近期行情，至少累積 30 天以上才有參考價值。</p></details>` : ''}
  </section>`;
}

// ---------- 歷史 ----------
function chartTheme() {
  return { muted: css('--muted'), line: css('--line'), buy: css('--buy'), sell: css('--sell'), accent: css('--accent'), font: css('--f-mono') };
}
function killCharts() { S.charts.forEach(c => c.destroy()); S.charts = []; }

// 長頁面拆成子分頁：#history/review、#history/ops …
const subOf = (view, list) => { const x = location.hash.slice(1).split('/'); return x[0] === view && list.some(l => l[0] === x[1]) ? x[1] : list[0][0]; };
const subTabs = (view, list, cur) => `<nav class="seg sub-t" aria-label="分類">${list.map(([k, n]) => `<a href="#${view}/${k}" ${k === cur ? 'aria-current="page"' : ''}>${n}</a>`).join('')}</nav>`;
const HIST = [['review', '判斷檢討'], ['ops', '操作'], ['bt', '回測走勢'], ['log', '每日紀錄']];
function viewHistory() {
  const H = S.history, tab = subOf('history', HIST);
  const numeric = S.config.indicators.filter(d => d.type !== 'state');
  let sel = 'mvrv';
  try { sel = localStorage.getItem('radar.ind') || sel; } catch {}
  if (!numeric.find(d => d.id === sel)) sel = numeric[0].id;
  app.innerHTML = `
    <div class="panel-head"><h2>歷史紀錄</h2><span class="sub mono">${H.length} 筆快照・${esc(H[0]?.date)} 起</span></div>
    ${subTabs('history', HIST, tab)}
    ${tab === 'review' ? reviewCard() + anomalyPanel() : ''}
    ${tab !== 'bt' ? '' : `${S.bt.length ? `<section class="panel">
      <div class="panel-head"><h3 style="font-size:16px">回測：近 4 年評分與價格</h3><span class="sub">每天只用當時已知的資料計分</span></div>
      <div class="chart-box tall"><canvas id="c0" aria-label="近 4 年回測：BTC 價格、CBS、CTS 與週期指數"></canvas></div>
      <p class="sub">綠區為 CBS ≥ 12（啟動抄底批次），紅區為 CTS ≥ 12（啟動減倉批次）。用來檢查歷史底部與頂部時，系統是否給出正確方向的信號；改了門檻，下次排程後回測會跟著更新。</p>
    </section>` : ''}
    <section class="panel">
      <div class="panel-head"><h3 style="font-size:16px">每日快照評分</h3><span class="sub">左軸：分數　右軸：BTC 價格</span></div>
      <div class="chart-box"><canvas id="c1" aria-label="CBS 與 CTS 評分及 BTC 價格走勢"></canvas></div>
    </section>
    <section class="panel">
      <div class="panel-head"><h3 style="font-size:16px">單一指標走勢</h3>
        <label class="sub">指標 <select id="indSel">${numeric.map(d => `<option value="${d.id}" ${d.id === sel ? 'selected' : ''}>${esc(d.name)}</option>`).join('')}</select></label></div>
      <div class="chart-box"><canvas id="c2" aria-label="單一指標數值走勢與門檻線"></canvas></div>
      <div class="sub" id="indNote"></div>
    </section>`}
    ${tab === 'ops' && S.dec?.ledger?.length ? `<section class="panel">
      <div class="panel-head"><h3 style="font-size:16px">操作紀錄</h3><span class="sub">系統依規則觸發的每一筆買入與減倉</span></div>
      <div class="tbl-wrap"><table class="ledger"><thead><tr><th>日期</th><th>信號</th><th>BTC</th><th>目標現貨</th></tr></thead><tbody>
      ${[...S.dec.ledger].reverse().map(l => `<tr><td class="mono">${esc(l.date)}</td><td><span class="dec-tag ${l.type === 'buy' ? 'buy' : 'sell'}">${esc(l.label)}</span></td><td class="mono">${usd(l.price)}</td><td class="mono"><b>${l.type === 'buy' ? '提高到' : '降到'} ${l.target}%</b></td></tr>`).join('')}
      </tbody></table></div>
      <p class="sub">${esc(S.config.position?.note || '')}</p>
    </section>` : ''}
    ${tab === 'ops' ? signalHistory() : ''}
    ${tab === 'log' ? '<section class="panel" id="logPanel"></section>' : ''}`;
  if (tab === 'log') renderLog();
  if (tab !== 'bt') return;
  drawHistory(sel);
  document.getElementById('indSel').addEventListener('change', e => {
    try { localStorage.setItem('radar.ind', e.target.value); } catch {}
    drawHistory(e.target.value);
  });
}

// ---------- 每日紀錄（分頁） ----------
const LOG = { src: 'snap', page: 0, size: 20, open: null };
const lvClass = (lv, side) => !lv || /無信號/.test(lv) ? '' : side;

// 回測紀錄沒有存操作建議，依當天分數用同一套邏輯推算
function btDecision(i) {
  // 回測紀錄與今天共用同一份逐日計畫（S.dec.plan 與 S.rows 一一對應）
  const r = S.bt[i], p = S.dec?.plan?.[i];
  return { ...(p || { tone: 'hold', title: '—', action: '', notes: [] }),
    cbsLevel: levelFor(S.config.levels.cbs, r.cbs ?? 0).name, ctsLevel: levelFor(S.config.levels.cts, r.cts ?? 0).name };
}

function logRows() {
  if (LOG.src === 'bt' && S.bt.length) {
    return S.bt.map((r, i) => ({ i, date: r.date, btcPrice: r.price, cbs: r.cbs, cts: r.cts, idx: r.idx, cbsConfirm: r.cbsConfirm, ctsConfirm: r.ctsConfirm, bt: true })).reverse();
  }
  return [...S.history].reverse();
}

function logDetail(r) {
  const dec = r.bt ? btDecision(r.i) : r.decision;
  const head = dec
    ? `<div class="ld-dec ${esc(dec.tone)}"><b>${esc(dec.title)}</b><span>${esc(dec.action)}</span>${dec.notes?.length ? `<ul>${dec.notes.map(n => `<li>${esc(n)}</li>`).join('')}</ul>` : ''}${dec.target ? `<span class="sub">目標倉位：${esc(targetText(dec.target))}</span>` : ''}</div>`
    : `<div class="ld-dec"><b>${esc(r.action || '—')}</b><span class="sub">舊網站匯入紀錄，沒有逐項判斷。</span></div>`;
  if (!r.values || r.legacy) return head + (r.bt ? '<p class="sub">回測紀錄只保存分數；各指標數值從每日快照開始保存。</p>' : '');
  const defs = S.config.indicators.filter(d => r.values[d.id] != null);
  return head + `<div class="ld-grid">${defs.map(d => {
    const it = r.items?.[d.id] || [], p = r.pct?.[d.id];
    const chip = (v, cls, lab) => v == null ? '' : `<span class="chip ${cls} ${v ? 'on' : ''}">${lab} <b>${v}</b></span>`;
    return `<div class="ld-item"><span class="ld-name">${esc(d.name)}</span><span class="mono">${fmtVal(d, { value: r.values[d.id] })}${p != null ? ` <span class="pct">4 年 ${Math.round(p)}%</span>` : ''}</span><span class="ld-chips">${chip(it[0], 'buy', '抄')}${chip(it[1], 'sell', '止')}</span></div>`;
  }).join('')}</div>`;
}

function renderLog() {
  const el = document.getElementById('logPanel'); if (!el) return;
  const all = logRows();
  const pages = Math.max(1, Math.ceil(all.length / LOG.size));
  LOG.page = Math.min(LOG.page, pages - 1);
  const rows = all.slice(LOG.page * LOG.size, (LOG.page + 1) * LOG.size);
  const key = r => (r.bt ? 'b' : 's') + r.date;
  el.innerHTML = `
    <div class="panel-head"><h3 style="font-size:16px">每日紀錄</h3>
      ${S.bt.length ? `<div class="seg" role="tablist">
        <button role="tab" aria-selected="${LOG.src === 'snap'}" data-src="snap">每日快照</button>
        <button role="tab" aria-selected="${LOG.src === 'bt'}" data-src="bt">回測紀錄</button></div>` : ''}</div>
    <p class="sub">${LOG.src === 'bt' ? '回測紀錄：用現在的規則重算過去每一天，操作建議依當天分數推算。' : '每日快照：每天 10:00 定稿時的數據、各指標得分與操作建議。點任一天展開。'}</p>
    <div class="tbl-wrap"><table class="log">
      <thead><tr><th>日期</th><th>BTC</th><th>CBS</th><th>CTS</th><th>指數</th><th>操作建議</th></tr></thead>
      <tbody>${rows.map(r => {
        const dec = r.bt ? btDecision(r.i) : r.decision;
        const cl = r.bt ? dec.cbsLevel : r.cbsLevel, tl = r.bt ? dec.ctsLevel : r.ctsLevel;
        const k = key(r), open = LOG.open === k;
        return `<tr class="click ${open ? 'open' : ''}" data-log="${k}" tabindex="0" aria-expanded="${open}">
          <td class="mono c-date">${esc(r.date)}${r.legacy ? '<span class="legacy-tag" title="從舊網站匯入，當時的評分規則與現在不同">舊</span>' : ''}</td>
          <td class="mono c-price">${usd(r.btcPrice)}</td>
          <td class="c-cbs" data-l="抄底"><span class="mono">${r.cbs ?? '—'}</span> <span class="pill ${lvClass(cl, 'b')}">${esc(cl || '')}</span>${r.cbsConfirm != null ? `<div class="sub mono">確認 ${r.cbsConfirm}%</div>` : ''}</td>
          <td class="c-cts" data-l="止盈"><span class="mono">${r.cts ?? '—'}</span> <span class="pill ${lvClass(tl, 's')}">${esc(tl || '')}</span>${r.ctsConfirm != null ? `<div class="sub mono">確認 ${r.ctsConfirm}%</div>` : ''}</td>
          <td class="mono c-idx" data-l="指數">${r.idx != null ? Math.round(r.idx) : '—'}</td>
          <td class="wrap c-dec"><span class="dec-tag ${esc(dec?.tone || '')}">${esc(dec?.title || r.action || '—')}</span></td>
        </tr>${open ? `<tr class="ld-row"><td colspan="6">${logDetail(r)}</td></tr>` : ''}`;
      }).join('')}</tbody>
    </table></div>
    <nav class="pager" aria-label="分頁">
      <button data-pg="first" ${LOG.page === 0 ? 'disabled' : ''}>最新</button>
      <button data-pg="prev" ${LOG.page === 0 ? 'disabled' : ''}>‹ 較新</button>
      <span class="mono">第 ${LOG.page + 1} / ${pages} 頁・共 ${all.length} 天</span>
      <button data-pg="next" ${LOG.page >= pages - 1 ? 'disabled' : ''}>較舊 ›</button>
      <button data-pg="last" ${LOG.page >= pages - 1 ? 'disabled' : ''}>最舊</button>
    </nav>
    ${LOG.src === 'snap' && S.history.some(h => h.legacy) ? '<p class="sub">標「舊」的是從舊網站匯入的紀錄，分數依當時的規則計算。</p>' : ''}`;
  el.querySelectorAll('[data-src]').forEach(b => b.addEventListener('click', () => { LOG.src = b.dataset.src; LOG.page = 0; LOG.open = null; renderLog(); }));
  el.querySelectorAll('[data-pg]').forEach(b => b.addEventListener('click', () => {
    const m = { first: 0, prev: LOG.page - 1, next: LOG.page + 1, last: pages - 1 };
    LOG.page = Math.max(0, Math.min(pages - 1, m[b.dataset.pg])); LOG.open = null; renderLog();
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }));
  const toggle = tr => { LOG.open = LOG.open === tr.dataset.log ? null : tr.dataset.log; renderLog(); };
  el.querySelectorAll('tr[data-log]').forEach(tr => {
    tr.addEventListener('click', () => toggle(tr));
    tr.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(tr); } });
  });
}

function drawBacktest() {
  if (!S.bt.length || !window.Chart || !document.getElementById('c0')) return;
  const t = chartTheme(), B = S.bt;
  const step = Math.max(1, Math.floor(B.length / 400));
  const R = B.filter((_, i) => i % step === 0 || i === B.length - 1);
  const zone = (k, min) => R.map(r => (r[k] ?? 0) >= min ? 1 : null);
  S.charts.push(new Chart(document.getElementById('c0'), {
    type: 'line',
    data: { labels: R.map(r => r.date), datasets: [
      { label: 'BTC', data: R.map(r => r.price), borderColor: t.accent, borderWidth: 1.6, pointRadius: 0, yAxisID: 'yp' },
      { label: 'CBS', data: R.map(r => r.cbs), borderColor: t.buy, borderWidth: 1.2, pointRadius: 0, yAxisID: 'ys', stepped: true },
      { label: 'CTS', data: R.map(r => r.cts), borderColor: t.sell, borderWidth: 1.2, pointRadius: 0, yAxisID: 'ys', stepped: true },
      { label: '週期指數', data: R.map(r => r.idx), borderColor: t.muted, borderWidth: 1, borderDash: [3, 3], pointRadius: 0, yAxisID: 'yi' },
      { label: '抄底區', data: zone('cbs', 12), backgroundColor: t.buy + '33', borderWidth: 0, pointRadius: 0, fill: 'origin', yAxisID: 'yz' },
      { label: '止盈區', data: zone('cts', 12), backgroundColor: t.sell + '33', borderWidth: 0, pointRadius: 0, fill: 'origin', yAxisID: 'yz' },
    ] },
    options: {
      responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: 'index', intersect: false },
      plugins: { legend: { labels: { color: t.muted, boxWidth: 10, font: { family: t.font, size: 11 }, filter: i => !/區/.test(i.text) } },
        tooltip: { filter: i => !/區/.test(i.dataset.label), titleFont: { family: t.font }, bodyFont: { family: t.font } } },
      scales: {
        x: { grid: { display: false }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, maxRotation: 0, autoSkipPadding: 24, callback: function (v) { return this.getLabelForValue(v).slice(0, 7); } } },
        yp: { type: 'logarithmic', position: 'left', grid: { color: t.line }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, callback: v => [1e4, 2e4, 5e4, 1e5, 2e5, 5e5].includes(v) ? '$' + v / 1000 + 'k' : '' } },
        ys: { position: 'right', min: 0, max: 28, grid: { display: false }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, stepSize: 4 } },
        yi: { display: false, min: 0, max: 100 },
        yz: { display: false, min: 0, max: 1 },
      },
    },
  }));
}

function drawHistory(sel) {
  killCharts();
  if (!window.Chart) return;
  drawBacktest();
  const t = chartTheme(), H = S.history, labels = H.map(h => shortDate(h.date));
  const cbsMax = S.config.indicators.filter(d => (d.tier || 'core') === 'core').reduce((a, d) => a + ruleMax(d.cbs), 0);
  const base = {
    responsive: true, maintainAspectRatio: false, animation: false,
    interaction: { mode: 'index', intersect: false },
    plugins: { legend: { labels: { color: t.muted, boxWidth: 12, font: { family: t.font, size: 11 } } }, tooltip: { titleFont: { family: t.font }, bodyFont: { family: t.font } } },
  };
  const ax = extra => ({ grid: { color: t.line }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, maxRotation: 0, autoSkipPadding: 14 }, ...extra });
  const lvLine = (v, c, lab) => ({ label: lab, data: H.map(() => v), borderColor: c, borderWidth: 1, borderDash: [5, 4], pointRadius: 0, yAxisID: 'y' });
  S.charts.push(new Chart(document.getElementById('c1'), {
    type: 'line',
    data: { labels, datasets: [
      { label: 'CBS 抄底', data: H.map(h => h.cbs), borderColor: t.buy, backgroundColor: t.buy, pointRadius: 2, borderWidth: 2, stepped: 'middle', yAxisID: 'y' },
      { label: 'CTS 止盈', data: H.map(h => h.cts), borderColor: t.sell, backgroundColor: t.sell, pointRadius: 2, borderWidth: 2, stepped: 'middle', yAxisID: 'y' },
      { label: 'BTC', data: H.map(h => h.btcPrice), borderColor: t.muted, backgroundColor: t.muted, pointRadius: 0, borderWidth: 1.2, borderDash: [4, 3], yAxisID: 'y1' },
      lvLine(12, t.buy, '一級門檻 12'),
    ] },
    options: { ...base, plugins: { ...base.plugins, legend: { ...base.plugins.legend, labels: { ...base.plugins.legend.labels, filter: i => !/門檻/.test(i.text) } } }, scales: {
      x: ax({ grid: { display: false } }),
      y: ax({ min: 0, max: cbsMax, ticks: { color: t.muted, stepSize: 4, font: { family: t.font, size: 11 } } }),
      y1: ax({ position: 'right', grid: { display: false }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, callback: v => '$' + Math.round(v / 1000) + 'k' } }),
    } },
  }));
  const def = S.config.indicators.find(d => d.id === sel);
  const vals = H.map(h => h.values?.[sel] ?? null);
  const n = vals.filter(v => v != null).length;
  document.getElementById('indNote').textContent = n < 2 ? `目前只有 ${n} 筆 ${def.name} 數值，每日排程累積後就會畫出走勢。` : '虛線為抄底（綠）與止盈（紅）門檻。';
  const th = [];
  for (const side of ['cbs', 'cts']) for (const p of parts(def[side])) {
    if (p.field || !p.tiers) continue;
    p.tiers.forEach(tr => th.push({ label: `${SIDE[side].name} ${tr.pts} 分`, data: H.map(() => tr.t), borderColor: side === 'cbs' ? t.buy : t.sell, borderWidth: 1, borderDash: [5, 4], pointRadius: 0, fill: false }));
  }
  // 資金費率 + OI：右軸加畫未平倉量（十億美元）
  const oiVals = sel === 'funding' ? H.map(h => h.values?.oi ?? null) : null;
  const hasOi = oiVals && oiVals.some(v => v != null);
  if (hasOi) document.getElementById('indNote').textContent += '　右軸：未平倉合約 OI（十億美元）。';
  S.charts.push(new Chart(document.getElementById('c2'), {
    type: 'line',
    data: { labels, datasets: [{ label: def.name.replace(' + OI', ''), data: vals, borderColor: t.accent, backgroundColor: t.accent, pointRadius: 3, borderWidth: 2, spanGaps: true, yAxisID: 'y' },
      ...(hasOi ? [{ label: 'OI（十億美元）', data: oiVals, borderColor: t.muted, backgroundColor: t.muted, pointRadius: 2, borderWidth: 1.5, borderDash: [4, 3], spanGaps: true, yAxisID: 'y1' }] : []),
      ...th.map(d => ({ ...d, yAxisID: 'y' }))] },
    options: { ...base, plugins: { ...base.plugins, legend: hasOi ? { ...base.plugins.legend, labels: { ...base.plugins.legend.labels, filter: i => !/分$/.test(i.text) } } : { display: false } },
      scales: { x: ax({ grid: { display: false } }), y: ax({}), ...(hasOi ? { y1: ax({ position: 'right', grid: { display: false }, ticks: { color: t.muted, font: { family: t.font, size: 11 }, callback: v => '$' + v + 'B' } }) } : {}) } },
  }));
}

// ---------- 數據狀態 ----------
function viewSources() { app.innerHTML = sourcesHtml(); }
// ETF 流量三方比對：TFTC（主來源）、CoinMarketCap、BGeometrics，單位百萬美元
function etfCheckHtml() {
  const e = S.latest.etfSources; if (!e?.check?.length) return '';
  const f = v => v == null ? '<span class="sub">—</span>' : `${v > 0 ? '+' : ''}${v.toLocaleString('en-US', { maximumFractionDigits: 1 })}`;
  const U = { tftc: 'TFTC', cmc: 'CMC 初值', bg: 'BGeometrics' };
  return `<h4>ETF 流量來源比對（百萬美元）</h4>
    <div class="tbl-wrap"><table class="etfchk"><thead><tr><th>交易日</th><th>TFTC（採用）</th><th>CoinMarketCap</th><th>BGeometrics</th><th>計入</th></tr></thead><tbody>
    ${e.check.slice(0, 10).map(x => `<tr><td class="mono">${esc(x.date.slice(5))}</td><td class="mono">${f(x.tftc)}</td><td class="mono ${x.flag.includes('cmc') ? 'bad' : ''}">${f(x.cmc)}</td><td class="mono ${x.flag.includes('bg') ? 'bad' : ''}">${f(x.bg)}</td><td class="sub">${U[x.used] || x.used}</td></tr>`).join('')}
    </tbody></table></div>
    <p class="sub">主來源 TFTC 整理 SoSoValue 與 Farside 的各檔基金數字，會回頭修正，不完整的交易日先不發布（目前到 ${esc(e.tftc || '—')}）。TFTC 還沒發布的交易日先用 CoinMarketCap 初值${e.prelim?.length ? `（${e.prelim.map(esc).join('、')}）` : ''}，發布後自動改用 TFTC。紅字＝與採用值差距超過 5,000 萬美元且超過 20%。BGeometrics 只在抓取當下取值、之後不修正，所以近期常有差距。</p>`;
}
function sourcesHtml() {
  const src = S.latest.sources || {};
  const ids = Object.keys(src);
  const bad = ids.filter(k => !src[k].ok);
  return `
    <div class="panel-head"><h2>數據狀態</h2><span class="sub">每天台灣時間約 10:10 定稿，下午與晚上再更新數次</span></div>
    <div class="notice" style="border-color:${bad.length ? 'var(--sell)' : 'var(--buy)'};background:${bad.length ? 'var(--sell-soft)' : 'var(--buy-soft)'}">
      ${bad.length ? `<b class="bad">${bad.length} 個來源異常</b>：${bad.map(k => esc(src[k].name)).join('、')}` : '<b class="ok">所有數據來源正常</b>'}　最近一次執行 ${twTime(S.latest.updatedAt)}
    </div>
    <div class="grid2 srcs">${[...ids].sort((a, b) => src[a].ok - src[b].ok).map(k => {
      const s = src[k];
      const defs = S.config.indicators.filter(d => (S.latest.indicators[d.id]?.source || d.source) === k);
      return `<details class="panel src" ${s.ok ? '' : 'open'}>
        <summary class="src-head"><h3>${esc(s.name)}</h3><span class="${s.ok ? 'ok' : 'bad'}">${s.ok ? '正常' : '異常'}</span></summary>
        <div class="sub">檢查於 ${twTime(s.checkedAt)}（${ago(s.checkedAt)}）</div>
        ${s.error ? `<div class="err">${esc(s.error)}</div>` : ''}
        ${s.note ? `<div class="sub">備援：${esc(s.note)}</div>` : ''}
        <div class="tbl-wrap"><table><tbody>${defs.map(d => { const ind = S.latest.indicators[d.id]; return `<tr>
          <td>${esc(d.name)}</td><td class="mono">${fmtVal(d, ind)}</td>
          <td class="${ind?.ok ? 'ok' : 'bad'}" style="font-weight:400">${ind?.ok ? '✓' : '✕'}</td>
          <td class="sub mono">${esc(ind?.asOf || ind?.date || '—')}</td></tr>`; }).join('')}</tbody></table></div>
        ${k === 'etf_tftc' ? etfCheckHtml() : ''}
      </details>`; }).join('')}</div>`;
}


// ---------- 評分規則 ----------
const RULES = [['plan', '等級與批次'], ['ind', '指標門檻'], ['exec', '執行規則']];
function viewRules() {
  const C = S.config, tab = subOf('rules', RULES);
  const lv = (side, cls) => `<table><thead><tr><th>分數</th><th>等級</th><th>建議行動</th></tr></thead><tbody>${C.levels[side].map((l, i, a) =>
    `<tr><td class="mono">${l.min}${a[i + 1] ? '–' + (a[i + 1].min - 1) : '+'}</td><td><span class="pill ${i > 2 ? cls : ''}">${esc(l.name)}</span></td><td class="wrap">${esc(l.action)}</td></tr>`).join('')}</tbody></table>`;
  const batches = side => {
    const B = C.levels[side].filter(l => l.batch);
    const hasCoin = B.some(l => l.batch.btc);
    return `<table><thead><tr><th>批次</th><th>分數</th><th>目標現貨</th>${hasCoin ? '<th>BTC / ETH</th>' : ''}<th>天數</th>${hasCoin ? '<th>執行方式</th>' : ''}<th>觸發條件與備註</th></tr></thead><tbody>${B.map(l => {
      const b = l.batch; return `<tr><td><b>${esc(b.label)}</b></td><td class="mono">${l.min}+</td><td class="mono">${side === 'cbs' ? '≥ ' : '≤ '}${b.target}%</td>${hasCoin ? `<td class="mono">${b.btc}% / ${b.eth}%</td>` : ''}<td class="mono">${b.days}</td>${hasCoin ? `<td>${esc(b.exec || (b.limit ? '限價 ' + b.limit : ''))}</td>` : ''}<td class="wrap">${esc(b.trigger)}。<span class="sub">${esc(b.note)}</span></td></tr>`; }).join('')}</tbody></table>`;
  };
  const ext = side => (C.extremes?.[side] || []).map(x => esc(x.label)).join('、');
  const core = C.indicators.filter(d => (d.tier || 'core') === 'core');
  const cbsMax = core.reduce((a, d) => a + ruleMax(d.cbs), 0), ctsMax = core.reduce((a, d) => a + ruleMax(d.cts), 0);
  const cfgLink = C.repo ? `<a href="https://github.com/${esc(C.repo)}/edit/main/config/indicators.json" target="_blank" rel="noopener">在 GitHub 編輯設定檔</a>` : '設定檔 <code>config/indicators.json</code>';
  app.innerHTML = `
    <div class="panel-head"><h2>評分與倉位規則</h2><span class="sub mono">CBS 滿分 ${cbsMax}・CTS 滿分 ${ctsMax}</span></div>
    ${subTabs('rules', RULES, tab)}
    ${tab === 'plan' ? `    <div class="grid2">
      <section class="panel"><h3 style="font-size:16px;color:var(--buy)">抄底等級 CBS</h3><div class="tbl-wrap">${lv('cbs', 'b')}</div></section>
      <section class="panel"><h3 style="font-size:16px;color:var(--sell)">止盈等級 CTS</h3><div class="tbl-wrap">${lv('cts', 's')}</div></section>
    </div>
    <section class="panel">
      <h3 style="font-size:16px">分批抄底計畫</h3>
      <div class="tbl-wrap">${batches('cbs')}</div>
      <p class="sub">極端信號（任一出現即可觸發第四批）：${ext('cbs')}。買入後若 CBS 跌回 8 分以下且週期指數回升到 25 以上，可能是假底部，暫停後續批次。</p>
    </section>
    <section class="panel">
      <h3 style="font-size:16px">分批止盈計畫</h3>
      <div class="tbl-wrap">${batches('cts')}</div>
      <p class="sub">極端頂部信號：${ext('cts')}。牛市頂部分 3–4 批把現貨的 50–70% 換回穩定幣，保留 30–50% 核心倉位。</p>
    </section>` : ''}
    ${tab === 'ind' ? `    <section class="panel">
      <h3 style="font-size:16px">核心指標門檻</h3>
      <div class="tbl-wrap"><table><thead><tr><th>指標</th><th>抄底得分</th><th>止盈得分</th></tr></thead>
      <tbody>${C.indicators.filter(d => (d.tier || 'core') === 'core').map(d => `<tr class="click" data-ind="${d.id}"><td><b>${esc(d.name)}</b><div class="sub">${esc(d.group)}・最高 ${ruleMax(d.cbs)} / ${ruleMax(d.cts)} 分</div></td><td class="mono small">${ruleText(d.cbs, d)}</td><td class="mono small">${ruleText(d.cts, d)}</td></tr>`).join('')}</tbody></table></div>
      <p class="sub">點任一列可查看完整說明。</p>
    </section>
    <section class="panel">
      <h3 style="font-size:16px">輔助確認指標</h3>
      <p class="sub prose">不改變 CBS / CTS 等級。各項分數加總後除以「有數值的項目」滿分，得到確認度：${(C.confirm?.bands || []).map((b, i, a) => `${b.min}%${a[i + 1] ? '–' + (a[i + 1].min - 1) + '%' : '+'} 為「${esc(b.name)}」`).join('、')}。進入抄底或止盈批次時，確認度弱建議延長分批天數，確認度強可照計畫執行。</p>
      <div class="tbl-wrap"><table><thead><tr><th>指標</th><th>底部確認</th><th>頂部確認</th></tr></thead>
      <tbody>${C.indicators.filter(d => d.tier === 'aux').map(d => `<tr class="click" data-ind="${d.id}"><td><b>${esc(d.name)}</b><div class="sub">${esc(d.group)}</div></td><td class="mono small">${ruleText(d.cbs, d)}</td><td class="mono small">${ruleText(d.cts, d)}</td></tr>`).join('')}</tbody></table></div>
    </section>` : ''}
    ${tab === 'exec' ? `    ${C.trend ? `<section class="panel prose">
      <h3 style="font-size:16px">趨勢保護（保底減倉）</h3>
      <p>${esc(C.trend.note)}</p>
      <div class="tbl-wrap"><table><thead><tr><th>階段</th><th>條件</th><th>目標現貨</th></tr></thead><tbody>${C.trend.stages.map(st => `<tr><td><b>${esc(st.label)}</b></td><td class="wrap">連續跌破 ${esc(C.trend.maName)} ${st.days} 天</td><td class="mono">≤ ${st.target}%</td></tr>`).join('')}</tbody></table></div>
      <p class="sub">回測（2022/11 至今）只在 2025/11/14 觸發一次（$94,517），之後 180 天最低跌 33%；2024 年中與 2025 年 2 月的回調都沒有誤觸發。樣本只有一個週期，請持續觀察。</p>
    </section>` : ''}
    <section class="panel">
      <h3 style="font-size:16px">執行規則</h3>
      <p class="sub prose">第一、二批：近 7 天有 3 天達到分數即可，另外可由機構資金路線觸發（第一批：週期指數低於 15 且 ETF 近 30 日淨流量在上市以來最低 10%，近 10 天有 5 天；第二批：週期指數低於 13 且 ETF 流量在最低 5%，近 10 天有 2 天）；第三、四批需連續 3 天達標。已執行的批次會被記住，不會因分數上下跳動而重複或倒退；下一批距上一批至少 7 天（第二批在價格較第一批再跌 20% 時可提前，第三批在再跌 30% 時可提前）；買入後 CBS 跌回 8 分以下且週期指數回升到 25 以上時暫停後續批次，CBS 重回 12 分持續 3 天或週期指數再跌破 15 時繼續；週期指數連續 30 天 ≥ 50 視為抄底週期結束。</p>
      <p class="sub prose">回測與操作紀錄已模擬各來源的實際延遲（例如鏈上指標約晚 7 天），每一天只用當時真正拿得到的數據，結果與實際上線時一致。</p>
    </section>
    <section class="panel prose">
      <h3 style="font-size:16px">如何調整</h3>
      <p>所有門檻、等級、分批計畫與指標說明都寫在${cfgLink}。改完存檔後網站會自動重新部署，儀表板立刻用新規則計分；歷史快照保留當天的分數。</p>
      <p>每個門檻的 <code>t</code> 是數值界線、<code>pts</code> 是得分；<code>"dir": "below"</code> 代表低於界線得分，<code>"above"</code> 代表高於界線得分。</p>
    </section>` : ''}`;
}

// ---------- 計算工具 ----------
const CALC_KEY = 'radar.calc';
function viewCalc() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(CALC_KEY) || '{}'); } catch {}
  const t = S.dec?.target, def = t?.cap ?? t?.floor ?? '';
  const ep = S.latest.indicators.ethbtc?.fields?.p, lim = S.config.ethFilter?.pct ?? 30;
  const btcDef = ep != null && ep > lim ? 100 : 65;
  const v = (k, d = '') => esc(saved[k] ?? d);
  app.innerHTML = `
    <div class="panel-head"><h2>倉位計算工具</h2><span class="sub">輸入你實際的持倉，算出要買賣多少才能達到目標比例</span></div>
    <section class="panel calc">
      <form id="calcForm" autocomplete="off">
        <fieldset><legend>現貨持倉</legend>
          <label for="c_btc">BTC 數量<input id="c_btc" inputmode="decimal" placeholder="例：0.5" value="${v('btc')}"></label>
          <label for="c_btcp">BTC 價格（USD）<input id="c_btcp" inputmode="decimal" value="${v('btcp', S.latest.btcPrice)}"></label>
          <label for="c_eth">ETH 數量<input id="c_eth" inputmode="decimal" placeholder="沒有就留空" value="${v('eth')}"></label>
          <label for="c_ethp">ETH 價格（USD）<input id="c_ethp" inputmode="decimal" value="${v('ethp', S.latest.ethPrice ? Math.round(S.latest.ethPrice) : '')}"></label>
        </fieldset>
        <fieldset><legend>套利池（穩定幣）</legend>
          <label for="c_cash">金額（USD）<input id="c_cash" inputmode="decimal" placeholder="例：20000" value="${v('cash')}"></label>
        </fieldset>
        <fieldset><legend>目標</legend>
          <label for="c_tgt">目標現貨比例（%）<input id="c_tgt" inputmode="decimal" value="${v('tgt', def)}"></label>
          <label for="c_btcw">買入時 BTC 佔比（%）<input id="c_btcw" inputmode="decimal" value="${btcDef}"></label>
          <p class="sub">${def !== '' ? `目前生效中的目標：${esc(targetText(t))}，已自動帶入。` : '目前沒有生效中的目標，可自行輸入想要的比例。'}${ep != null ? `ETH/BTC 目前在近 4 年 ${Math.round(ep)}% 百分位，${ep > lim ? 'ETH 相對偏貴，買入預設全買 BTC' : 'ETH 相對便宜，買入預設 BTC 65% / ETH 35%'}。` : ''}賣出時依 BTC 與 ETH 現有市值等比例賣出。</p>
        </fieldset>
      </form>
      <div id="calcOut" class="calc-out" aria-live="polite"></div>
    </section>`;
  const f = document.getElementById('calcForm');
  const num = id => { const x = parseFloat(String(document.getElementById(id).value).replace(/,/g, '')); return Number.isFinite(x) ? x : 0; };
  const run = () => {
    const btc = num('c_btc'), btcp = num('c_btcp'), eth = num('c_eth'), ethp = num('c_ethp'), cash = num('c_cash'), tgt = num('c_tgt'), btcw = Math.min(100, Math.max(0, num('c_btcw')));
    try { localStorage.setItem(CALC_KEY, JSON.stringify({ btc: btc || '', eth: eth || '', cash: cash || '', tgt: document.getElementById('c_tgt').value })); } catch {}
    const vb = btc * btcp, ve = eth * ethp, spot = vb + ve, total = spot + cash;
    const out = document.getElementById('calcOut');
    if (!total) { out.innerHTML = '<p class="sub">輸入持倉後會顯示目前比例與需要買賣的數量。</p>'; return; }
    const cur = spot / total * 100, want = total * tgt / 100, diff = want - spot;
    const money = x => '$' + Math.round(x).toLocaleString('en-US');
    let act;
    if (!tgt) act = '<p>請輸入目標現貨比例。</p>';
    else if (Math.abs(diff) < total * 0.005) act = `<p class="calc-big">已在目標附近，不需調整。</p>`;
    else if (diff > 0) {
      const buyB = diff * btcw / 100, buyE = diff - buyB;
      act = `<p class="calc-big buy">買入 ${money(diff)}</p><ul><li>BTC：${money(buyB)}${btcp ? `（約 ${(buyB / btcp).toFixed(5)} BTC）` : ''}</li>${buyE > 1 ? `<li>ETH：${money(buyE)}${ethp ? `（約 ${(buyE / ethp).toFixed(4)} ETH）` : ''}</li>` : ''}</ul>${diff > cash ? '<p class="stale">套利池金額不足以買到目標。</p>' : ''}`;
    } else {
      const sell = -diff, sb = spot ? sell * vb / spot : 0, se = sell - sb;
      act = `<p class="calc-big sell">賣出 ${money(sell)}</p><ul><li>BTC：${money(sb)}${btcp ? `（約 ${(sb / btcp).toFixed(5)} BTC）` : ''}</li>${se > 1 ? `<li>ETH：${money(se)}${ethp ? `（約 ${(se / ethp).toFixed(4)} ETH）` : ''}</li>` : ''}</ul>`;
    }
    out.innerHTML = `
      <div class="calc-now"><span>總資金 <b class="mono">${money(total)}</b></span><span>現貨 <b class="mono">${money(spot)}</b></span><span>目前比例 <b class="mono">${cur.toFixed(1)}%</b></span></div>
      <div class="pos-bar"><i style="width:${Math.min(100, cur)}%"></i></div>
      ${act}
      ${tgt ? `<p class="sub">調整後：現貨 ${money(want)}・套利池 ${money(total - want)}（現貨 ${tgt}%）</p>` : ''}`;
  };
  f.addEventListener('input', run);
  f.addEventListener('submit', e => e.preventDefault());
  run();
}

// ---------- 使用說明 ----------
// 近一個週期表現：直接用目前數據計算，不寫死
function guidePerf() {
  const y = S.rv?.system, R = S.rows; if (!y || R.length < 2) return '';
  let pk = 0, dd = 0; for (const r of R) { pk = Math.max(pk, r.price); dd = Math.max(dd, 1 - r.price / pk); }
  return `<li><b>近一個週期（${esc(R[0].date)} 至今）</b>：依系統信號操作，目前約為起始資金的 ${y.multiple.toFixed(1)} 倍，最大回撤 ${Math.round(y.maxDrawdown)}%；同期一直持有 BTC 約 ${(S.latest.btcPrice / R[0].price).toFixed(1)} 倍，最大回撤 ${Math.round(dd * 100)}%。</li>`;
}
function viewGuide() {
  const C = S.config, LB = C.levels.cbs, LS = C.levels.cts, T = C.trend;
  const core = C.indicators.filter(d => (d.tier || 'core') === 'core'), aux = C.indicators.filter(d => d.tier === 'aux'), info = C.indicators.filter(d => d.tier === 'info');
  const cbsMax = core.reduce((a, d) => a + ruleMax(d.cbs), 0), ctsMax = core.reduce((a, d) => a + ruleMax(d.cts), 0);
  const lvRows = (L, side) => L.map((l, i) => `<tr><td class="mono">${l.min}${L[i + 1] ? '–' + (L[i + 1].min - 1) : '+'}</td><td>${esc(l.name)}</td><td class="wrap">${l.batch ? `現貨${side === 'cbs' ? '提高' : '降'}到總資金的 <b>${l.batch.target}%</b>` : esc(l.action)}</td></tr>`).join('');
  app.innerHTML = `<article class="guide prose">
    <h2>使用說明</h2>
    <p class="lead">BTC 週期雷達每天整理鏈上、技術、情緒與資金流向等指標，判斷比特幣處在週期的哪個位置，並告訴你現貨應該佔總資金的多少比例。目標是在週期底部分批買進、在過熱或趨勢轉弱時分批減倉，其餘時間不動。</p>

    <h3>每天只要看三件事</h3>
    <ol>
      <li><b>今日操作建議</b>：系統今天唯一的結論，例如「持有，不加不減」「執行第一批（第 2/3 天）」「趨勢保護第一段」。</li>
      <li><b>建議現貨比例</b>：分成兩個數字。「一路跟單的人」是系統從 2022 年起每次訊號都照做後，現在該有的比例；「現在才進場的人」只看今天哪些條件成立。拿你實際的比例比較，要買賣多少，用「計算工具」換算。</li>
      <li><b>週期位置指數</b>：0–100，看市場是在變冷還是變熱。CBS、CTS 都是 0 分時，它仍會反映方向；30 天變化超過 10 點會特別提醒。</li>
    </ol>

    <h3>資金怎麼分</h3>
    <p>策略資金分成兩塊：<b>套利池</b>（穩定幣，平時做資金費率或期現套利賺取收益）與<b>現貨</b>（BTC，條件允許時配置部分 ETH）。系統只控制一個數字：<b>現貨市值佔策略資金的比例</b>。緊急備用金不算在策略資金內。</p>

    <h3>信號怎麼產生</h3>
    <p><b>核心評分</b>由 ${core.length} 項指標組成：抄底評分 CBS 滿分 ${cbsMax}、止盈評分 CTS 滿分 ${ctsMax}。每項指標用兩種門檻計分，取較高分：</p>
    <ul>
      <li><b>手冊固定門檻</b>：來自歷史大底與大頂，例如 MVRV Z-Score 跌破 0、週線 RSI 跌破 30。</li>
      <li><b>近 4 年相對位置</b>：數值落在近 4 年最低（或最高）的 10%、5%、2% 時給 1、2、3 分。週期一輪比一輪淺時，靠它維持反應。</li>
    </ul>
    <div class="tbl-wrap"><table><thead><tr><th>CBS 分數</th><th>等級</th><th>動作</th></tr></thead><tbody>${lvRows(LB, 'cbs')}</tbody></table></div>
    <div class="tbl-wrap"><table><thead><tr><th>CTS 分數</th><th>等級</th><th>動作</th></tr></thead><tbody>${lvRows(LS, 'cts')}</tbody></table></div>

    <h3>執行規則</h3>
    <ul>
      <li><b>抄底分級標準</b>：越前面的批次條件越寬、金額越小。第一批：CBS 近 7 天有 3 天達 12 分；或週期指數低於 15，同時 ETF 近 30 日淨流量落在上市以來最低 10%（機構賣壓），近 10 天有 5 天。第二批：CBS 近 7 天有 3 天達 16 分；或週期指數低於 13，同時 ETF 流量落在最低 5%（機構投降，通常接近階段底部），近 10 天有 2 天。機構路線只在有 ETF 的時代成立，ETF 以前的熊市仍只看 CBS。第三、四批是深度熊市才會出現的條件，仍需連續 3 天達標。</li>
      <li><b>為什麼看 ETF</b>：現貨 ETF、上市公司與國家儲備讓 BTC 的持有者結構改變，熊市跌幅可能比過去淺，鏈上估值不一定跌到歷史極端；而機構大量贖回往往出現在階段低點附近，所以把機構資金流向納入抄底條件。</li>
      <li><b>批次有記憶</b>：已執行的批次不會因分數上下跳動而重複或倒退；下一批距上一批至少 7 天。抄底第二批在價格較第一批再跌 20% 時、第三批在再跌 30% 時可提前。</li>
      <li><b>假底部暫停</b>：買入後 CBS 跌回 8 分以下且週期指數回升到 25 以上，就暫停後續批次，已買部位續抱；CBS 重回 12 分持續 3 天，或週期指數再跌破 15 時繼續。</li>
      <li><b>極端信號</b>：${(C.extremes?.cbs || []).map(x => esc(x.label)).join('、')} 任一出現，可提前啟動抄底第四批。</li>
      <li><b>週期結束</b>：週期指數連續 30 天 ≥ 50，本輪抄底目標解除；連續 30 天 &lt; 40，本輪減倉上限解除。之後的新信號從第一批重新開始。</li>
    </ul>

    <h3>趨勢保護</h3>
    <p>${esc(T?.note || '')}</p>
    <ul>${(T?.stages || []).map(st => `<li>連續跌破 ${esc(T.maName)} ${st.days} 天：現貨降到總資金的 <b>${st.target}%</b> 以下。</li>`).join('')}</ul>
    <p>這是保底機制。2025 年 10 月 BTC 漲到約 12.5 萬美元時，估值類指標都沒有過熱，止盈評分沒有觸發；回測中是趨勢保護在 11 月約 9.45 萬美元處啟動減倉。</p>

    <h3>倉位怎麼執行</h3>
    <ul>
      <li><b>抄底是下限</b>：低於目標就買到目標，已經達到就不用加。</li>
      <li><b>減倉是上限</b>：高於目標就賣到目標，已經低於就不用賣。</li>
      <li><b>以市值計算</b>：幣價上漲會讓現貨比例自動變高，所以止盈時要以當下市值算。沒有信號時不做額外的再平衡。</li>
      <li><b>ETH 濾網</b>：${esc(C.ethFilter?.note || '')}</li>
      <li><b>計算工具</b>：輸入你的 BTC、ETH 數量與套利池金額，會算出目前比例，以及要達到目標需買賣多少美元與幣數。輸入的數字只存在你的瀏覽器。</li>
    </ul>

    <h3>網站分頁</h3>
    <ul>
      <li><b>總覽</b>：今日操作建議、週期位置指數、CBS／CTS、今日變化，以及標出每次買賣點的價格走勢圖。下方的行情狀態、組合信號、盤勢快照與新聞各是一行摘要，點開看細節。</li>
      <li><b>指標</b>：全部 ${C.indicators.length} 項，可用分類切換，也可以「只看有訊號的」。點任一張卡可看原理、判讀區間與目前判斷。「4 年 xx%」是近 4 年百分位，「至 10/28」表示來源數據的日期。</li>
      <li><b>短線</b>：清算地圖、套利池建議，以及衍生品、期權、現貨買盤三組短線指標。</li>
      <li><b>總經</b>：美國淨流動性、財政部帳戶、實質利率、美元指數、那斯達克（總體流動性），交易所存量與流量、ETF／企業／國家持倉、Strategy（供給與大戶），以及 FOMC、CPI、非農的事件日曆。頁首綜合判讀目前是順風或逆風；這些都不計分，只作背景。</li>
      <li><b>紀錄</b>：分成判斷檢討（日報判斷的命中率與指標異常）、操作（每一筆買賣與歷次訊號）、回測走勢、每日紀錄。</li>
      <li><b>計算</b>：輸入持倉，換算達到目標比例要買賣多少。</li>
      <li><b>規則</b>：等級與批次、每一項指標的完整門檻、執行規則。</li>
      <li><b>數據狀態</b>：各數據來源是否正常、更新到哪一天。</li>
      <li>手機上，紀錄、計算、規則、數據狀態與本說明都在底部的「更多」。</li>
    </ul>

    <h3>指標分類</h3>
    <ul>
      <li><b>輔助確認</b>（${aux.length} 項：ETF 流量、清算、籌碼結構等）：不改變等級，只看其他指標是否同步。確認度弱時，建議把分批天數拉長。</li>
      <li><b>短線盤勢</b>（${C.indicators.filter(d => d.tier === 'short').map(d => esc(d.name)).join('、')}）：反映 1–2 週的槓桿、避險需求與現貨買盤，不計分。用來判斷執行時機，例如資金費率過高時不追價、期權偏斜大幅升高代表市場在買保護。</li>
      <li><b>清算地圖</b>：依多家交易所未平倉量估算多空倉位的爆倉價分布。價格常被吸引到大型清算區，用來判斷短線可能被掃的方向，不計分。</li>
      <li><b>套利池建議</b>：比較資金費率套利與期現套利的年化收益，提示套利資金目前放哪一種較好。</li>
      <li><b>市場資訊</b>（${info.map(d => esc(d.name)).join('、')}）：僅供參考，不計分。</li>
    </ul>

    <h3>推播與檢討</h3>
    <ul>
      <li><b>Telegram 推播</b>：每天快照後推送操作建議與指標變化；盤中每 15 分鐘檢查一次，價格出現不自然的漲跌（門檻依波動率調整）、劇烈震盪、突破 30 日高低點、穿越 50 週均線、打到最大清算區，或快照太久沒更新時通知。</li>
      <li><b>判斷紀錄</b>：每天的日報會把短線偏向、信心、理由、目標與失效價位存成紀錄，之後看價格先碰到哪一邊來計分。</li>
      <li><b>每週檢討</b>：每週日整理命中率、指標可靠度、回撤狀況與修正提案，存到 Google Drive；提案經你同意才會修改系統。</li>
    </ul>

    <h3>數據與更新</h3>
    <ul>
      <li>每天台灣時間約 10:10 定稿當日快照；下午與晚上再更新數次，只更新網站數字，不寫入每日紀錄。</li>
      <li>BGeometrics 免費方案的鏈上指標約延遲 7 天。ETF 流量以 TFTC（整理 SoSoValue 與 Farside）為主，最近一天先用 CoinMarketCap 初值。回測會模擬各來源的延遲，每一天只用當時真正拿得到的數據，所以回測結果與實際使用一致。短線指標（Deribit、Coinbase、OKX）都是當天即時數據。</li>
      <li>改了設定，下次排程後回測會自動更新。</li>
    </ul>

    <h3>回測表現與限制</h3>
    <ul>
      ${guidePerf()}
      <li><b>長週期（2016/1 起，含 2018、2022 兩次深度熊市與 2020 疫情崩盤）</b>：年化約 67%，最大回撤 58.5%；一直持有 BTC 年化約 60%，最大回撤 84%。以 2016–2024 每一季為起點測 36 次，年化中位數約 41%（持有 BTC 約 36%），最大回撤中位數約 46%（持有 BTC 約 77%）。2022 年以前的鏈上數據改用 Coin Metrics 重建。</li>
      <li>這套系統的價值主要在把回撤減半；代價是牛市只吃到 BTC 漲幅的一部分。</li>
      <li>最大的回撤出現在 2019 下半年到 2020 疫情崩盤：抄底買滿後價格大漲，現貨被動升到九成以上，止盈指標沒有觸發，接著遇上崩盤。</li>
      <li>機構資金路線（週期指數＋ETF 流量）只有 2024 年後一個熊市可驗證，門檻可能偏樂觀，請持續觀察。</li>
      <li>同樣的信號下，固定比例配置 ETH 的表現較差；ETH/BTC 濾網在近一個週期全部改買 BTC。</li>
    </ul>

    <h3>調整設定</h3>
    <p>所有門檻、等級、目標比例與說明都在 ${C.repo ? `<a href="https://github.com/${esc(C.repo)}/blob/main/config/indicators.json" target="_blank" rel="noopener">config/indicators.json</a>` : '<code>config/indicators.json</code>'}。「規則」頁列出目前每一項的完整門檻。</p>

    <p class="sub">本網站依公開數據與既定規則自動判斷，僅供研究參考，不構成投資建議。請依自身風險承受能力決策。</p>
  </article>`;
}

// ---------- 更多（手機底部導覽的第五格） ----------
function viewMore() {
  const bad = Object.values(S.latest.sources || {}).filter(x => !x.ok).length;
  const L = [['history', '紀錄', '判斷檢討、操作、回測、每日紀錄'], ['calc', '計算工具', '換算要買賣多少才能達到目標比例'], ['rules', '規則', '等級、分批計畫與每項指標的門檻'], ['sources', '數據狀態', bad ? `<span class="bad">${bad} 個來源異常</span>` : '所有來源正常'], ['guide', '使用說明', '第一次使用先看這裡']];
  app.innerHTML = `<div class="panel-head"><h2>更多</h2></div><nav class="ov-more" aria-label="更多頁面">${L.map(([k, n, d]) => `<a href="#${k}"><b>${n}</b><span>${d}</span></a>`).join('')}</nav>`;
}

// ---------- 路由 ----------
const views = { overview: viewOverview, indicators: viewIndicators, short: viewShort, macro: viewMacro, history: viewHistory, sources: viewSources, rules: viewRules, calc: viewCalc, guide: viewGuide, more: viewMore };
const curView = () => { const v = location.hash.slice(1).split('/')[0]; return views[v] ? v : 'overview'; };
function route() {
  killCharts();
  if (!modal.hidden) closeModal();
  const v = curView();
  const inBar = ['overview', 'indicators', 'short', 'macro'].includes(v);
  document.querySelectorAll('nav.tabs a, nav.bar a, a.help').forEach(a => { const h = a.getAttribute('href').slice(1); if (h === v || (h === 'more' && !inBar && a.closest('nav.bar'))) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  window.scrollTo(0, 0);
  views[v]();
}
window.addEventListener('hashchange', route);
matchMedia('(prefers-color-scheme: dark)').addEventListener?.('change', () => { if (['history', 'overview'].includes(curView())) route(); });
new MutationObserver(() => { if (['history', 'overview'].includes(curView())) route(); }).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });

// ---------- 自動更新（iOS 加到主畫面時，App 不會重新載入，回到前景時主動檢查新數據） ----------
let checking = false, lastCheck = Date.now(), codeTag = null;
const tagOf = async p => { try { const r = await fetch(p, { method: 'HEAD', cache: 'no-store' }); return r.headers.get('etag') || r.headers.get('last-modified'); } catch { return null; } };
async function refresh(force = false) {
  if (checking || document.hidden) return;
  if (!force && Date.now() - lastCheck < 60e3) return;
  checking = true; lastCheck = Date.now();
  const btn = document.getElementById('refreshBtn'); btn?.classList.add('spin');
  try {
    // 網站程式更新了就整頁重新載入
    const tag = await tagOf('assets/app.js');
    if (tag && codeTag && tag !== codeTag) { location.reload(); return; }
    if (tag) codeTag = tag;
    const nl = await fetch('data/latest.json', { cache: 'no-store' }).then(r => r.json());
    if (force || nl.snapshotAt !== S.latest?.snapshotAt || nl.date !== S.latest?.date || nl.updatedAt !== S.latest?.updatedAt) {
      const y = window.scrollY;
      await load();
      if (modal.hidden) { killCharts(); views[curView()](); window.scrollTo(0, y); }
      toast(`已更新至 ${S.latest.date} 的數據`);
    } else if (force) toast('已是最新數據');
  } catch { if (force) toast('更新失敗，請檢查網路'); }
  finally { checking = false; btn?.classList.remove('spin'); }
}
function toast(msg) {
  let t = document.getElementById('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.setAttribute('role', 'status'); document.body.appendChild(t); }
  t.textContent = msg; t.classList.add('show'); clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2200);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
window.addEventListener('pageshow', e => { if (e.persisted) refresh(true); });
window.addEventListener('focus', () => refresh());
setInterval(() => refresh(), 10 * 60e3);
document.getElementById('refreshBtn')?.addEventListener('click', () => refresh(true));
tagOf('assets/app.js').then(t => { codeTag = t; });

load().then(route).catch(e => {
  app.innerHTML = `<div class="notice" style="border-color:var(--sell)">讀不到數據檔：${esc(e.message)}。請確認 data/latest.json 與 config/indicators.json 存在。</div>`;
});
