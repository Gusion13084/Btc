// 行情狀態與指標選用（2026-12-06 起，第二、三階段）：每次執行輸出 data/regime.json。
// 1) 抓傳統金融與借貸數據（FRED：VIX、高收益債利差、NFCI；DefiLlama：Aave 借款），序列只增不刪，存 data/series/
// 2) 判斷行情狀態（趨勢、傳統金融、美元、新資金、槓桿與借貸）與 8 個獨立群組的偏多／偏空，套用 config/regimes.json 的指標選用邏輯
// 3) 加上 --log（每日上午快照才加）：把當天狀態寫進 data/regime-log.json，並偵測指標異常寫進 data/anomalies.json
// 群組投票與信心加分屬「驗證中」：只記錄與顯示，不影響評分與倉位。
// 2026-12-13 起：槓桿群組影子票 leverage_v2（只寫進 regime-log，到 2027-01-31）。2026-12-20 起：交易所大額移動改為觀察事件（scripts/exevents.mjs），取代 12-13 的交易所異常值保護；槓桿群組影子票 leverage_v2（只寫進 regime-log，到 2027-01-31）。
// 2026-12-20 起：FRED 改用金鑰 API（公開 CSV 備援）；VIX／利差超過 4 天未更新時傳統金融投中性、狀態沿用前一天（暫行，複查日 2027-01-10）。
import { readFile, writeFile } from 'node:fs/promises';
import { exEvents, exEventText } from './exevents.mjs';

const ROOT = new URL('../', import.meta.url);
const read = async (p, fb) => { try { return JSON.parse(await readFile(new URL(p, ROOT), 'utf8')); } catch { return fb; } };
const write = (p, v) => writeFile(new URL(p, ROOT), JSON.stringify(v) + '\n');
const args = process.argv.slice(2), doLog = args.includes('--log'), noFetch = args.includes('--no-fetch');
const D = 864e5, addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * D).toISOString().slice(0, 10);
const r = (v, n = 1) => v == null || !Number.isFinite(v) ? null : +v.toFixed(n);
const merge = (a, b) => { const m = new Map(a.map(x => [x[0], x])); for (const x of b) if (x[0] && x[1] != null && Number.isFinite(x[1])) m.set(x[0], x); return [...m.values()].sort((x, y) => x[0] < y[0] ? -1 : 1); };
const valueAt = (ser, d) => { let v = null; for (const [x, y] of ser) { if (x > d) break; v = y; } return v; };
const lastOf = ser => ser?.length ? ser.at(-1) : null;
const pctRank = (arr, x) => arr.length ? (arr.filter(v => v < x).length + 0.5 * arr.filter(v => v === x).length) / arr.length * 100 : null;
const UA = { 'User-Agent': 'btc-cycle-radar/2.0 (+github actions)' };
async function get(url, type = 'json') {
  const res = await fetch(url, { headers: UA, signal: AbortSignal.timeout(40000) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return type === 'json' ? res.json() : res.text();
}

const config = await read('config/indicators.json');
const RG = await read('config/regimes.json');
const T = RG.thresholds;
const latest = await read('data/latest.json', {});
const today = latest.date;
const I = latest.indicators || {};
const sources = {};

// ---------- 1) 傳統金融與借貸數據 ----------
const SER = { vix: 'm_vix', hy: 'm_hy', nfci: 'm_nfci', aave: 'aave_borrow' };
const S = {};
for (const [k, f] of Object.entries(SER)) S[k] = await read(`data/series/${f}.json`, []);
if (!noFetch) {
  // 2026-12-20 起（使用者核准提案 1）：FRED 改用金鑰 API（api.stlouisfed.org，FRED_API_KEY）；公開 CSV 從 12-19 起對 GitHub Actions 回 403，只留作備援
  const fredKey = process.env.FRED_API_KEY || null;
  const fredRows = async id => {
    const errs = [];
    if (fredKey) {
      try {
        const j = await get(`https://api.stlouisfed.org/fred/series/observations?series_id=${id}&file_type=json&observation_start=${addDays(today, -1500)}&api_key=${fredKey}`);
        const rows = (j.observations || []).map(o => [o.date, o.value === '.' || o.value === '' ? null : +o.value]).filter(x => x[1] != null && Number.isFinite(x[1]));
        if (rows.length < 20) throw new Error('資料不足');
        return { rows, via: 'api' };
      } catch (e) { errs.push(`API ${e.message}`); }
    } else errs.push('未設定 FRED 金鑰');
    try {
      const t = await get(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${id}&cosd=${addDays(today, -1500)}`, 'text');
      const rows = t.trim().split(/\r?\n/).slice(1).map(l => l.split(',')).map(([d, v]) => [d, v === '.' || v === '' ? null : +v]).filter(x => x[1] != null && Number.isFinite(x[1]));
      if (rows.length < 20) throw new Error('資料不足');
      return { rows, via: 'csv', note: errs.join('；') };
    } catch (e) { errs.push(`公開 CSV ${e.message}`); }
    throw new Error(errs.join('；'));
  };
  const fred = async (key, id) => {
    try {
      const { rows, via, note } = await fredRows(id);
      S[key] = merge(S[key], rows); sources[key] = { ok: true, via, last: lastOf(S[key])[0], ...(note ? { note } : {}) };
    } catch (e) { sources[key] = { ok: false, error: e.message, last: lastOf(S[key])?.[0] ?? null }; }
  };
  await Promise.all([
    fred('vix', 'VIXCLS'), fred('hy', 'BAMLH0A0HYM2'), fred('nfci', 'NFCI'),
    (async () => {
      try {
        const j = await get('https://api.llama.fi/protocol/aave');
        const rows = (j.chainTvls?.borrowed?.tvl || []).map(x => [new Date(x.date * 1000).toISOString().slice(0, 10), Math.round(x.totalLiquidityUSD)]);
        if (rows.length < 100) throw new Error('資料不足');
        S.aave = merge(S.aave, rows); sources.aave = { ok: true, last: lastOf(S.aave)[0] };
      } catch (e) { sources.aave = { ok: false, error: e.message, last: lastOf(S.aave)?.[0] ?? null }; }
    })(),
  ]);
  for (const [k, f] of Object.entries(SER)) await write(`data/series/${f}.json`, S[k]);
}

const price = await read('data/series/price.json', []);
const eth = await read('data/series/eth.json', []);
const oi = await read('data/series/oi.json', []);
const stable = await read('data/series/stable.json', []);
const ndq = await read('data/series/m_ndq.json', []);
const dxy = await read('data/series/m_dxy.json', []);
const bt = await read('data/backtest.json', { fields: [], rows: [] });
const btLast = bt.rows.length ? Object.fromEntries(bt.fields.map((f, i) => [f, bt.rows.at(-1)[i]])) : {};
// 交易所大額移動事件（2026-12-20 起，取代 12-13 的保護）：照常投票，事件列為觀察項並追蹤之後走勢
// 價格：2017 年以前用 Coin Metrics 的日價格補，之後用網站的價格序列
const cmRows = (await read('data/series/cm_btc.json', { rows: [] })).rows || [];
const evPrice = merge(cmRows.filter(x => x[1] != null).map(x => [x[0], x[1]]), await read('data/series/price.json', []));
const exG = exEvents(await read('data/series/m_exNet.json', []), await read('data/series/m_exSply.json', []), today, evPrice);
const exGText = exEventText(exG);
await write('data/ex-events.json', { generatedAt: new Date().toISOString(), rule: exG.rule, stats: exG.stats, events: exG.events });
const chgAt = (ser, d, days) => { const a = valueAt(ser, d), b = valueAt(ser, addDays(d, -days)); return a != null && b ? (a / b - 1) * 100 : null; };

// ---------- 2) 行情狀態 ----------
const px = latest.btcPrice, ma = btLast.ma50w;
const trend = ma ? (px >= ma ? 'up' : 'down') : null;
const vix = lastOf(S.vix), hy = lastOf(S.hy), nfci = lastOf(S.nfci);
const hy30 = hy ? hy[1] - (valueAt(S.hy, addDays(hy[0], -30)) ?? hy[1]) : null;
// 過期規則（2026-12-20 起，暫行，複查日 2027-01-10）：VIX 或高收益債利差最新數據距今超過 STALE_DAYS 個日曆天（正常延遲 1–3 天），
// 傳統金融維度顯示「數據過期」、群組投中性，行情狀態的緊張／平穩沿用前一天的紀錄，regime-log 加 flag tradfi_stale
const STALE_DAYS = 4;
const ageOf = x => x ? Math.round((Date.parse(today) - Date.parse(x[0])) / D) : Infinity;
const staleParts = [['VIX', vix], ['高收益債利差', hy]].filter(([, x]) => ageOf(x) > STALE_DAYS);
const tradfiStale = staleParts.length > 0;
const tradfiStaleText = tradfiStale ? `傳統金融數據過期：${staleParts.map(([n, x]) => `${n}最新 ${x ? x[0] : '無'}（${x ? ageOf(x) + ' 天前' : '—'}）`).join('、')}，超過 ${STALE_DAYS} 天沒有更新。傳統金融群組暫投中性、行情狀態沿用前一天，過期數值不得當成目前狀態引用` : null;
const prevLogKey = tradfiStale ? (await read('data/regime-log.json', [])).filter(x => x.date < today && x.key).at(-1)?.key ?? null : null;
const freshTense = (vix && vix[1] >= T.vixTense) || (nfci && nfci[1] > T.nfciTense) || (hy30 != null && hy30 > T.hyWiden30);
const tense = tradfiStale ? /-tense$/.test(prevLogKey || '') : freshTense;
const panic = !tradfiStale && vix && vix[1] >= T.vixPanic;
const dxy30 = I.dxy?.fields?.chg30 ?? chgAt(dxy, lastOf(dxy)?.[0], 30);
const real30 = I.realrate?.fields?.chg30 ?? null;
const etfP30 = I.etf_flow?.fields?.p30 ?? null;
const st30 = I.stable30?.value ?? chgAt(stable, lastOf(stable)?.[0], 30);
const fundApr = I.fundapr?.value ?? null, basis = I.basis?.value ?? null;
// 槓桿：未平倉量 30 日變化減價格 30 日變化，在近 2 年的百分位；借貸：Aave 借款 30 日變化減 ETH 30 日變化，在近 4 年的百分位
const relSeries = (a, b, from) => a.filter(x => x[0] >= from).map(([d]) => { const x = chgAt(a, d, 30), y = chgAt(b, d, 30); return x != null && y != null ? [d, x - y] : null; }).filter(Boolean);
const oiRel = relSeries(oi, price, addDays(today, -760)), aaveRel = relSeries(S.aave, eth, addDays(today, -1500));
const oiRelP = oiRel.length > 200 ? pctRank(oiRel.slice(-730).map(x => x[1]), oiRel.at(-1)[1]) : null;
const aaveRelP = aaveRel.length > 200 ? pctRank(aaveRel.slice(-1460).map(x => x[1]), aaveRel.at(-1)[1]) : null;
const aave30 = lastOf(S.aave) ? chgAt(S.aave, lastOf(S.aave)[0], 30) : null;
const aave7 = lastOf(S.aave) ? chgAt(S.aave, lastOf(S.aave)[0], 7) : null;

const dims = {
  trend: { label: '趨勢', state: trend === 'up' ? '多頭' : trend === 'down' ? '空頭' : '—', detail: ma ? `價格 $${Math.round(px).toLocaleString('en-US')}，50 週均線 $${Math.round(ma).toLocaleString('en-US')}（${r((px / ma - 1) * 100)}%）` : '均線資料不足' },
  tradfi: { label: '傳統金融', state: tradfiStale ? '數據過期' : panic ? '恐慌' : tense ? '緊張' : '平穩', detail: [vix && `VIX ${vix[1]}（${vix[0]}）`, hy && `高收益債利差 ${hy[1]}%（${hy[0]}，30 天 ${hy30 >= 0 ? '+' : ''}${r(hy30, 2)}）`, nfci && `NFCI ${nfci[1]}（${nfci[0]}）`].filter(Boolean).join('・') + (tradfiStale ? `；數據過期，行情狀態沿用前一天（${tense ? '緊張' : '平穩'}）` : '') || '暫無數據' },
  dollar: { label: '美元與利率', state: dxy30 == null ? '—' : dxy30 > T.dxyStrong ? '走強' : dxy30 < T.dxyWeak ? '走弱' : '持平', detail: `美元指數 30 天 ${r(dxy30)}%${real30 != null ? `・實質利率 30 天 ${real30 >= 0 ? '+' : ''}${real30} 基點` : ''}` },
  money: { label: '新資金', state: (() => { const o = etfP30 != null && etfP30 <= T.etfOut, s = st30 != null && st30 < T.stableShrink, i = etfP30 != null && etfP30 >= T.etfIn, g = st30 != null && st30 > T.stableGrow; return o && s ? '流出' : i && g ? '流入' : o || s ? '偏流出' : i || g ? '偏流入' : '持平'; })(), detail: `ETF 30 日流量百分位 ${etfP30 ?? '—'}%・穩定幣 30 天 ${r(st30)}%${etfP30 != null && etfP30 <= T.etfOut && basis != null && basis < T.basisArb ? `・基差 ${basis}%（低於套利門檻，部分流出可能是基差套利平倉）` : ''}` },
  leverage: { label: '槓桿與借貸', state: aave7 != null && aave7 <= T.aaveDelever ? '去槓桿中' : (oiRelP != null && oiRelP >= T.levHot) || (aaveRelP != null && aaveRelP >= T.levHot) || (fundApr != null && fundApr > T.fundHot) ? '升溫' : '正常', detail: [oiRelP != null && `未平倉量相對價格 ${r(oiRelP, 0)} 百分位`, aaveRelP != null && `Aave 借款相對 ETH ${r(aaveRelP, 0)} 百分位`, aave7 != null && `Aave 借款 7 天 ${r(aave7)}%`, fundApr != null && `資金費率年化 ${fundApr}%`].filter(Boolean).join('・') },
};
const key = trend ? `${trend}-${tense || panic ? 'tense' : 'calm'}` : null;
const regime = key ? { key, ...RG.regimes[key] } : null;

// ---------- 群組投票（依行情解讀；驗證中） ----------
const v = (vote, text) => ({ vote, text });
const mvrv = I.mvrv?.value, fng = I.fng?.value, rsiw = I.rsi_w?.value, dvP = I.dvol?.fields?.p, exP = I.ex_netflow?.fields?.pct;
const votes = {
  valuation: mvrv == null ? v('—', '暫無數據') : mvrv <= T.mvrvCheap ? v('偏多', `MVRV Z ${mvrv} ≤${T.mvrvCheap}：週期低估（空頭中 90 天後平均 +19.8%）`) : mvrv >= T.mvrvHot ? v('偏空', `MVRV Z ${mvrv} 過熱`) : v('中性', `MVRV Z ${mvrv}`),
  momentum: (() => { const over = (fng != null && fng <= T.fngFear) || (rsiw != null && rsiw < T.rsiOversold), hot = fng != null && fng >= T.fngGreed; const t = `恐懼貪婪 ${fng ?? '—'}・週線 RSI ${r(rsiw) ?? '—'}`;
    if (over) return trend === 'down' ? v('中性', `${t}：超賣，但空頭中不可靠（極度恐懼後 90 天 +2.1%，基準 +7.1%）`) : v('偏多', `${t}：多頭中的回檔超賣`);
    if (hot) return trend === 'up' ? v('偏多', `${t}：貪婪代表動能（之後 30 天 +19.9%）`) : v('中性', t);
    return v('中性', t); })(),
  tradfi: tradfiStale ? v('中性', dims.tradfi.detail) : panic ? v('偏多', `${dims.tradfi.detail}：傳統市場恐慌（VIX ≥30 之後 30 天平均 +9.8%）`) : tense ? v('偏空', `${dims.tradfi.detail}：壓力會傳導到 BTC`) : v('中性', dims.tradfi.detail),
  dollar: dims.dollar.state === '走強' ? v('偏空', dims.dollar.detail) : dims.dollar.state === '走弱' ? v('偏多', dims.dollar.detail) : v('中性', dims.dollar.detail),
  vol: dvP == null ? v('—', '暫無數據') : dvP <= T.dvolLow ? (trend === 'down' ? v('偏空', `DVOL ${I.dvol.value}（${dvP} 百分位）：空頭中波動壓縮常向下突破`) : v('中性', `DVOL ${I.dvol.value}（${dvP} 百分位）：波動壓縮，留意突破`)) : dvP >= T.dvolHigh ? v('中性', `DVOL ${I.dvol.value}（${dvP} 百分位）：恐慌、波動放大`) : v('中性', `DVOL ${I.dvol.value}（${dvP} 百分位）`),
  money: /流出/.test(dims.money.state) ? v('偏空', dims.money.detail) : /流入/.test(dims.money.state) ? v('偏多', dims.money.detail) : v('中性', dims.money.detail),
  leverage: dims.leverage.state === '升溫' ? v('偏空', `${dims.leverage.detail}：槓桿或借貸增加得比價格快，之後跌幅較深`) : dims.leverage.state === '去槓桿中' ? v('中性', `${dims.leverage.detail}：去槓桿進行中，結束後才偏多`) : v('中性', dims.leverage.detail),
  exchange: (() => { const t = `交易所 7 日淨流量 ${I.ex_netflow?.value} BTC（${exP} 百分位）`;
    const ev = exG.active ? `；觀察中：近 ${exG.rule.recentDays} 天有大額移動（${exG.recent.map(e => `${e.date.slice(5)} ${e.pct > 0 ? '+' : ''}${e.pct}%`).join('、')}），可能是真實資金移動，也可能是交易所整理錢包` : '';
    const x = exP == null ? v('—', '暫無數據') : exP >= T.exIn ? (trend === 'down' ? v('偏空', `${t}：空頭中大量轉入是賣壓`) : v('偏多', `${t}：多頭中代表交易活絡`)) : exP <= T.exOut ? v('偏多', `${t}：大量提出，籌碼鎖定`) : v('中性', t);
    return x.vote === '—' ? x : v(x.vote, x.text + ev); })(),
};
const groups = RG.groups.map(g => ({ ...g, ...votes[g.id] }));
// 影子票（2026-12-13 使用者核准，只寫進 regime-log，不改網站與日報的正式投票）：
// leverage_v2：未平倉量偏熱時依資金費率正負區分。資金費率 ≥0（多單槓桿）→ 偏空；資金費率 <0（空單擁擠、軋空燃料）→ 中性；其餘同現行
const SH = RG.shadow || {};
const oiHot = oiRelP != null && oiRelP >= T.levHot, aaveHot = aaveRelP != null && aaveRelP >= T.levHot;
const shadow = {};
if (SH.leverage_v2 && today >= SH.leverage_v2.from && today <= SH.leverage_v2.until) {
  shadow.leverage_v2 = dims.leverage.state === '升溫' && oiHot && !aaveHot && fundApr != null && fundApr < 0 ? '中性' : votes.leverage.vote;
}
const bull = groups.filter(g => g.vote === '偏多').length, bear = groups.filter(g => g.vote === '偏空').length;

const out = {
  generatedAt: new Date().toISOString(), date: today, pending: !!latest.pending, note: RG.note,
  regime, dims, groups, count: { bull, bear, neutral: groups.length - bull - bear, total: groups.length },
  warnings: [exGText, tradfiStaleText].filter(Boolean), exEvents: exG.active ? { recent: exG.recent, stats: exG.stats } : undefined,
  tradfiStale: tradfiStale || undefined,
  sources,
};

// ---------- 3) 每日紀錄與異常偵測（只在上午快照執行） ----------
if (doLog) {
  const log = await read('data/regime-log.json', []);
  const row = { date: today, price: px, key, dims: Object.fromEntries(Object.entries(dims).map(([k, x]) => [k, x.state])), votes: Object.fromEntries(groups.map(g => [g.id, g.vote])), bull, bear,
    ...((exG.active || tradfiStale) ? { flags: [exG.active && 'ex_event', tradfiStale && 'tradfi_stale'].filter(Boolean) } : {}), ...(Object.keys(shadow).length ? { shadow } : {}) };
  const i = log.findIndex(x => x.date === today); if (i >= 0) log[i] = row; else log.push(row);
  await write('data/regime-log.json', log.sort((a, b) => a.date < b.date ? -1 : 1));

  const A = await read('data/anomalies.json', { events: [], cases: [] });
  const have = new Set(A.events.map(e => e.key));
  const add = e => { if (!have.has(e.key)) { A.events.push(e); have.add(e.key); } };
  // (a) 信號失靈：偏多／偏空區間出現後 7 天，走勢相反且超過 1 倍預期波動（DVOL 換算）
  const hist = (await read('data/history.json', [])).filter(h => !h.legacy && h.date >= addDays(today, -40));
  const bandOf = (d, x) => d.bands?.find(b => b.to == null || x < b.to) || null;
  for (const h of hist) {
    const p7 = valueAt(price, addDays(h.date, 7)); if (addDays(h.date, 7) > today || !p7 || !h.btcPrice) continue;
    const ret = (p7 / h.btcPrice - 1) * 100, dv = h.values?.dvol; if (!dv) continue;
    const sig = dv / Math.sqrt(365) * Math.sqrt(7);
    for (const d of config.indicators) {
      if (!d.bands || d.bandField) continue;
      const x = h.values?.[d.id]; if (x == null || !Number.isFinite(+x)) continue;
      const b = bandOf(d, +x); if (!b || (b.tone !== 'buy' && b.tone !== 'sell')) continue;
      const fail = b.tone === 'buy' ? ret < -sig : ret > sig;
      if (fail) add({ key: `sig|${h.date}|${d.id}`, type: '信號失靈', date: h.date, found: today, id: d.id, name: d.name, band: b.label, tone: b.tone === 'buy' ? '偏多' : '偏空', value: +x, ret7: r(ret), sigma7: r(sig), regime: log.find(l => l.date === h.date)?.key ?? null,
        text: `${d.name}「${b.label}」（${b.tone === 'buy' ? '偏多' : '偏空'}）出現後 7 天 BTC ${ret >= 0 ? '+' : ''}${r(ret)}%，超過 1 倍預期波動 ${r(sig)}%` });
    }
  }
  // (b) 關係反轉：BTC 與各市場的週報酬相關，最近 13 週和之前 52 週正負號相反且差距 ≥0.4
  const weekly = ser => { const m = new Map(); for (const [d, x] of ser) { const t = new Date(d + 'T00:00:00Z'); const fri = addDays(d, (5 - t.getUTCDay() + 7) % 7); m.set(fri, x); } return m; };
  const wret = ser => { const m = weekly(ser), ks = [...m.keys()].sort(), o = new Map(); for (let i = 1; i < ks.length; i++) o.set(ks[i], Math.log(m.get(ks[i]) / m.get(ks[i - 1]))); return o; };
  const wdiff = ser => { const m = weekly(ser), ks = [...m.keys()].sort(), o = new Map(); for (let i = 1; i < ks.length; i++) o.set(ks[i], m.get(ks[i]) - m.get(ks[i - 1])); return o; };
  const corr = (a, b) => { const n = a.length; if (n < 8) return null; const ma = a.reduce((s, x) => s + x, 0) / n, mb = b.reduce((s, x) => s + x, 0) / n; let c = 0, va = 0, vb = 0; for (let i = 0; i < n; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; } return va && vb ? c / Math.sqrt(va * vb) : null; };
  const B = wret(price);
  const pairs = [['那斯達克', wret(ndq)], ['美元指數', wret(dxy)], ['VIX', wdiff(S.vix)], ['高收益債利差', wdiff(S.hy)], ['ETH', wret(eth)]];
  const rel = [];
  for (const [name, X] of pairs) {
    const ks = [...B.keys()].filter(k => X.has(k) && Number.isFinite(X.get(k)) && Number.isFinite(B.get(k))).sort();
    const rec = ks.slice(-13), pre = ks.slice(-65, -13);
    const cr = corr(rec.map(k => B.get(k)), rec.map(k => X.get(k))), cp = corr(pre.map(k => B.get(k)), pre.map(k => X.get(k)));
    rel.push({ name, recent13w: r(cr, 2), prior52w: r(cp, 2) });
    if (cr != null && cp != null && Math.sign(cr) !== Math.sign(cp) && Math.abs(cr - cp) >= 0.4) {
      const wk = rec.at(-1);
      add({ key: `rel|${wk}|${name}`, type: '關係反轉', date: wk, found: today, name: `BTC × ${name}`, recent13w: r(cr, 2), prior52w: r(cp, 2), regime: key,
        text: `BTC 與${name}的週報酬相關，最近 13 週 ${r(cr, 2)}，之前 52 週 ${r(cp, 2)}，正負號反轉` });
    }
  }
  out.relations = rel;
  A.events.sort((a, b) => a.date < b.date ? 1 : -1);
  await write('data/anomalies.json', A);
} else {
  // 盤中更新：沿用上午快照時算好的關係表
  const prev = await read('data/regime.json', null);
  if (prev?.relations) out.relations = prev.relations;
}
await write('data/regime.json', out);
console.log(`行情狀態：${regime?.name ?? '—'}・偏多群組 ${bull}・偏空群組 ${bear}${doLog ? '（已記錄）' : ''}`);
