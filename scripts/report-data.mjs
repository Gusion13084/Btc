// 日報用數據摘要：讀取網站資料檔，輸出當日日報需要的所有數字（JSON）
// 用法：node scripts/report-data.mjs
import { readFile } from 'node:fs/promises';
import { exEvents, exEventText } from './exevents.mjs';
const J = async p => JSON.parse(await readFile(new URL('../' + p, import.meta.url), 'utf8'));
const [l, h, m, c, b] = await Promise.all([J('data/latest.json'), J('data/history.json'), J('data/liqmap.json'), J('config/indicators.json'), J('data/backtest.json')]);
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
const rows = b.rows.map(r => Object.fromEntries(b.fields.map((f, i) => [f, r[i]])));
const at = n => rows[rows.length - 1 - n];
const snap = h.at(-1);
// 交易所大額移動事件（2026-12-20 起，取代 12-13 的保護）：數值可以引用，但事件後 7 天要列為觀察項，並同時寫出兩種解讀
const exG = await J('data/ex-events.json').then(E => { const t = l.date, from = new Date(Date.parse(t + 'T00:00:00Z') - E.rule.recentDays * 864e5).toISOString().slice(0, 10); const recent = E.events.filter(e => e.date >= from && e.date <= t); return { active: recent.length > 0, recent, events: E.events, stats: E.stats, rule: E.rule }; })
  .catch(async () => exEvents(await J('data/series/m_exNet.json').catch(() => []), await J('data/series/m_exSply.json').catch(() => []), l.date));
const exGText = exEventText(exG);
// 傳統金融數據過期（2026-12-20 起，暫行）：regime.mjs 判定 VIX／利差超過 4 天沒更新時，日報不得把過期數值當成目前狀態引用
const RGW = await J('data/regime.json').then(R => R.tradfiStale ? (R.warnings || []).filter(w => w.startsWith('傳統金融數據過期')) : []).catch(() => []);
const WATCHED = exG.active ? new Set(['ex_netflow', 'ex_reserve']) : new Set();
const pct = (a, x) => x ? +((a / x - 1) * 100).toFixed(1) : null;
const prev = h.filter(x => x.date < snap.date && !x.legacy).at(-1) || null;
const bandOf = (d, v) => { if (!d.bands || v == null || !Number.isFinite(+v)) return null; return d.bands.find(b => b.to == null || +v < b.to) || null; };
const ind = c.indicators.map(d => {
  const v = l.indicators[d.id] || {};
  const bv = d.bandField ? v.fields?.[d.bandField] : v.value;
  const band = bandOf(d, bv);
  const pv = prev?.values?.[d.id] ?? null;
  const pband = d.bandField ? null : bandOf(d, pv);
  return { id: d.id, name: d.name, tier: d.tier || 'core', group: d.group, value: v.display ?? v.value ?? null, p4y: v.fields?.p ?? null,
    band: band ? `${band.label}（${band.tone || 'neu'}）` : null, prevValue: pv, prevBand: pband && band && pband.label !== band.label ? pband.label : undefined,
    prevP4y: prev?.pct?.[d.id] ?? null,
    fields: v.fields || {}, asOf: v.asOf ?? null, ok: v.ok ?? false, detail: v.detail || '', score: snap.items?.[d.id] ?? null, prevScore: prev?.items?.[d.id] ?? null,
    ...(WATCHED.has(d.id) ? { watch: '近 7 天有交易所大額移動：可以引用，但要同時寫出「真實資金移動」與「交易所整理錢包」兩種解讀（見 check.warnings、exEvents）' } : {}) };
});
const out = {
  check: {
    today, dataDate: l.date, snapshotAt: l.snapshotAt, pending: !!l.pending,
    // 盤中更新（pending）只要當天上午快照（history 最後一筆是今天）已存在就不影響日報
    isToday: l.date === today && snap.date === today,
    failedSources: Object.entries(l.sources || {}).filter(([, s]) => !s.ok).map(([k, s]) => `${s.name}: ${s.error}`),
    // 數據警示：日報要照實提到，並遵守其中「不作為判斷理由」的限制
    warnings: [exGText, ...RGW].filter(Boolean),
  },
  price: { btc: l.btcPrice, eth: l.ethPrice, d1: pct(at(0).price, at(1)?.price), d7: pct(at(0).price, at(7)?.price), d30: pct(at(0).price, at(30)?.price), price30dAgo: at(30)?.price },
  cycleIndex: { value: l.index, zone: l.indexZone, d7: at(7)?.idx != null ? +(l.index - at(7).idx).toFixed(1) : null, d30: at(30)?.idx != null ? +(l.index - at(30).idx).toFixed(1) : null },
  ma50w: at(0).ma50w, ethbtcP4y: at(0).ethPct,
  scores: { cbs: snap.cbs, cbsMax: 28, cbsLevel: snap.cbsLevel, cbsConfirm: snap.cbsConfirm, cts: snap.cts, ctsMax: 25, ctsLevel: snap.ctsLevel, ctsConfirm: snap.ctsConfirm },
  decision: snap.decision,
  previous: prev && { date: prev.date, btcPrice: prev.btcPrice, cbs: prev.cbs, cts: prev.cts, cbsLevel: prev.cbsLevel, ctsLevel: prev.ctsLevel, idx: prev.idx, decisionTitle: prev.decision?.title },
  arb: l.arb ?? null,
  events: l.events ?? [],
  entrySignals: l.signals || null, // 進出場訊號（不分進場時間）
  // 行情狀態與指標選用（2026-12-06 起；群組投票驗證中）
  regime: await (async () => { try { const R = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../data/regime.json', import.meta.url), 'utf8'));
    const A = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../data/anomalies.json', import.meta.url), 'utf8').catch(() => '{"events":[]}'));
    return { key: R.regime?.key, name: R.regime?.name, summary: R.regime?.summary, focus: R.regime?.focus, downweight: R.regime?.downweight, confirm: R.regime?.confirm,
      dims: Object.fromEntries(Object.entries(R.dims || {}).map(([k, x]) => [k, { label: x.label, state: x.state, detail: x.detail }])),
      groups: (R.groups || []).map(g => ({ id: g.id, name: g.name, vote: g.vote, text: g.text })), count: R.count, relations: R.relations || [],
      newAnomalies: (A.events || []).filter(e => e.found === today).map(e => ({ type: e.type, date: e.date, name: e.name, text: e.text })) }; } catch { return null; } })(),
  combos: await (async () => { try { const c = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../data/combos.json', import.meta.url), 'utf8')); return { base: c.base, items: c.combos.map(x => ({ name: x.name, active: x.active, since: x.since, met: x.met, total: x.total, conds: x.conds, stats: x.stats, current: x.current ?? null })) }; } catch { return null; } })(),
  review: await (async () => { try { const r = JSON.parse(await (await import('node:fs/promises')).readFile(new URL('../data/review.json', import.meta.url), 'utf8')); return { journal: { method: r.journal.method, hitRate: r.journal.hitRate, matured: r.journal.matured, total: r.journal.total, outcomes: r.journal.outcomes, invalidatedRate: r.journal.invalidatedRate, byBias: r.journal.byBias, byHorizon: r.journal.byHorizon, byLiq5: r.journal.byLiq5, direction: r.journal.direction, avgMfe: r.journal.avgMfe, avgMae: r.journal.avgMae, byIndicator: r.journal.byIndicator, recent: r.journal.recent.slice(0, 7),
      // 還沒結算的判斷（2026-12-13 起）：新判斷方向和這些相反時，日報要寫明「取代 MM-DD 判斷」或「與 MM-DD 判斷不同時間尺度，並存」
      openCalls: r.journal.recent.filter(j => j.status === '進行中').map(j => ({ date: j.date, bias: j.bias, horizonDays: j.horizonDays, endDate: j.endDate, target: j.target, invalidation: j.invalidation, summary: j.summary })) }, signals: r.signals.filter(x => x.n >= 3), system: r.system, ledgerChanges: r.ledgerChanges }; } catch { return null; } })(),
  levels: { cbs: c.levels.cbs.map(x => ({ min: x.min, name: x.name, target: x.batch?.target ?? null })), cts: c.levels.cts.map(x => ({ min: x.min, name: x.name, target: x.batch?.target ?? null })) },
  indicators: ind,
  // 交易所大額移動事件（觀察項，2026-12-20 起）
  exEvents: exG.active ? { recent: exG.recent, stats: exG.stats } : null,
  // 固定清算讀數（2026-11-30 使用者核准）：日報每天照抄這一組，原樣寫入 journal.liqSnap；金額單位：億美元
  liqSnap: (() => {
    const e = v => v == null ? null : +(v / 1e8).toFixed(2), ratio = x => x?.long && x?.short ? +(x.long / x.short).toFixed(2) : null;
    const zones = a => (a || []).map(z => ({ price: z.price, usd: e(z.usd), dist: z.dist }));
    return { at: m.generatedAt, price: m.price,
      near5: { long: e(m.near5?.long), short: e(m.near5?.short), ratio: ratio(m.near5) },
      near10: { long: e(m.near10?.long), short: e(m.near10?.short), ratio: ratio(m.near10) },
      h24: { long: e(m.realized?.h24?.long), short: e(m.realized?.h24?.short) },
      longZones: zones(m.topLong), shortZones: zones(m.topShort) };
  })(),
  liquidation: { generatedAt: m.generatedAt, method: m.method, exchanges: m.exchanges, price: m.price, near5: m.near5, near10: m.near10, topShort: m.topShort, topLong: m.topLong, realized: m.realized },
  last14: rows.slice(-14).map(r => ({ date: r.date, price: r.price, cbs: r.cbs, cts: r.cts, idx: r.idx })),
  lags: l.lags,
};
console.log(JSON.stringify(out, null, 1));
