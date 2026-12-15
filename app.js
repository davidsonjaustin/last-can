/* Last Can: an offline taper-and-quit tracker for nicotine pouches.
   Everything lives in localStorage on this device. No network calls. */
'use strict';
(function () {

// ---------- constants ----------
const KEY = 'lastcan.v1';
const DAY = 864e5;
// What kind of day it is (one per day)...
const DAY_TYPES = {
  work:   { label: 'Workday', ico: '💼' },
  off:    { label: 'Day off', ico: '🛋️' },
  travel: { label: 'Travel',  ico: '✈️' }
};
// ...and what's on it (any number). Each one nudges the day's budget. The nudge is
// learned from your own logs once there's data; these are only the starting guesses.
const DAY_TAGS = {
  long:   { label: 'Long day',       ico: '⏳', mult: 1.15 },
  stress: { label: 'Stressful',      ico: '😣', mult: 1.15 },
  drink:  { label: 'Drinking',       ico: '🍺', mult: 1.3 },
  game:   { label: 'Gaming',         ico: '🎮', mult: 1.15 },
  social: { label: 'Party / social', ico: '🎉', mult: 1.25 },
  drive:  { label: 'Lots of driving', ico: '🚗', mult: 1.1 },
  sick:   { label: 'Sick / tired',   ico: '🤒', mult: 1.0 }
};
const TRIGGERS = ['Bored', 'Work stress', 'After a meal', 'Coffee', 'Driving', 'Drinking', 'Social', 'Screens / gaming', 'Just woke up', 'Anxious', 'Tired', 'Habit'];
const WD = { none: 'None', mild: 'Mild', moderate: 'Moderate', rough: 'Rough' };
const WEEK_ORDER = [1, 2, 3, 4, 5, 6, 0];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
function defaultWeek() {
  return [0, 1, 2, 3, 4, 5, 6].map((d) => (d >= 1 && d <= 5)
    ? { kind: 'work', wake: '06:30', sleep: '22:30', tags: [] }
    : { kind: 'off', wake: '08:30', sleep: '23:30', tags: [] });
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const C_SERIES = '#2fae8c';           // single-series bars (validated vs dark surface)
const C_WORK = '#338ced', C_OFF = '#e76624'; // two-series pair, validated (CVD ΔE 27.5)
const ACTION_IDEAS = {
  'Bored': 'stand up, refill water, 5-minute walk',
  'Work stress': '10 slow breaths, then one small task',
  'After a meal': 'brush teeth or chew gum right away',
  'Coffee': 'switch hands: coffee with gum or seeds instead',
  'Driving': 'keep gum/seeds in the car, put on a podcast',
  'Drinking': 'decide my limit before going out; hold a drink not a pouch',
  'Social': 'tell one person I\'m quitting',
  'Screens / gaming': 'water bottle at the desk, stretch between games',
  'Just woke up': 'shower + breakfast before anything',
  'Anxious': 'walk outside for 5 minutes',
  'Tired': 'short walk or cold water on face',
  'Habit': 'wait 10 minutes first, then decide'
};

// ---------- state ----------
function defaultState() {
  return {
    v: 1,
    settings: {
      onboarded: false,
      rollover: 4,
      week: defaultWeek(),   // index = JS weekday (0 = Sunday): your usual kind, hours and activities
      pricePerCan: null,
      pouchesPerCan: 15,
      strengths: [3, 6],
      goalDate: '',
      goalLabel: '',
      why: ''
    },
    logs: [],      // {id, t, mg, triggers[], early?, lapse?}
    days: {},      // key -> {type, wake, sleep, tags[], wd?, checked}  (a check-in; overrides the usual week)
    cravings: [],  // {id, start, end, outcome:'passed'|'used', triggers[]}
    ifthen: [],    // {id, trigger, action}
    plan: null,    // {start, quitDate, method, base:{work,off,travel}, tagMult:{tag:x}, pouchesPerDay, created}
    notes: '',
    meta: { created: Date.now(), lastBackup: 0, dismissed: {}, quitMoves: 0, readiness: {} }
  };
}

const isObj = (x) => x && typeof x === 'object' && !Array.isArray(x);
const isHM = (x) => typeof x === 'string' && /^\d{1,2}:\d{2}$/.test(x);
const isKey = (x) => typeof x === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(x);
// Coerce anything loaded (including a restored backup) into a shape the app can't crash on.
// A pouch can have more than one reason. Older saves had a single "trigger".
function trigList(x) {
  const a = Array.isArray(x.triggers) ? x.triggers : (x.trigger ? [x.trigger] : []);
  return [...new Set(a.filter((t) => typeof t === 'string' && t))];
}
const trigsOf = (x) => (x && Array.isArray(x.triggers)) ? x.triggers : [];
function countTriggers(list) {
  const c = {};
  list.forEach((x) => trigsOf(x).forEach((t) => { c[t] = (c[t] || 0) + 1; }));
  return c;
}
// Chip row where each tap turns a reason on or off. Calls onChange with the new list.
function bindTrigChips(el, list, onChange) {
  el.querySelectorAll('.chips [data-trig]').forEach((b) => b.onclick = () => {
    const t = b.dataset.trig;
    const i = list.indexOf(t);
    if (i >= 0) list.splice(i, 1); else list.push(t);
    b.classList.toggle('on', i < 0);
    if (onChange) onChange(list);
  });
}

function sanitize(s) {
  const d = defaultState();
  if (!isObj(s)) return d;
  const st = isObj(s.settings) ? s.settings : {};
  const out = {
    ...d, ...s,
    settings: { ...d.settings, ...st },
    meta: { ...d.meta, ...(isObj(s.meta) ? s.meta : {}) }
  };
  const set = out.settings;
  // Usual week. Older saves had workDays + workday/day-off hours: convert them.
  const oldWake = isObj(st.wake) ? st.wake : {}, oldSleep = isObj(st.sleep) ? st.sleep : {};
  const oldWork = Array.isArray(st.workDays) ? st.workDays : null;
  const dw = defaultWeek();
  set.week = [0, 1, 2, 3, 4, 5, 6].map((i) => {
    const w = Array.isArray(st.week) && isObj(st.week[i]) ? st.week[i] : null;
    const kind = w && DAY_TYPES[w.kind] ? w.kind : (oldWork ? (oldWork.includes(i) ? 'work' : 'off') : dw[i].kind);
    const b = kind === 'work' ? 'work' : 'off';
    return {
      kind,
      wake: w && isHM(w.wake) ? w.wake : (isHM(oldWake[b]) ? oldWake[b] : dw[i].wake),
      sleep: w && isHM(w.sleep) ? w.sleep : (isHM(oldSleep[b]) ? oldSleep[b] : dw[i].sleep),
      tags: w && Array.isArray(w.tags) ? w.tags.filter((t) => DAY_TAGS[t]) : []
    };
  });
  delete set.wake; delete set.sleep; delete set.workDays;
  set.strengths = Array.isArray(set.strengths) ? set.strengths.map(Number).filter((x) => x > 0 && x <= 50) : [];
  if (!set.strengths.length) set.strengths = [3, 6];
  set.rollover = clamp(Number(set.rollover) || 0, 0, 6);
  set.pricePerCan = fixPrice(set.pricePerCan);
  const us = set.usual;
  set.usual = isObj(us) && us.n > 0 ? { n: Number(us.n), pm: Math.max(0, Number(us.pm) || 0), mg: Number(us.mg) > 0 ? Number(us.mg) : Math.max(...set.strengths) } : null;
  out.logs = (Array.isArray(s.logs) ? s.logs : []).filter((l) => isObj(l) && l.t > 0 && l.mg > 0)
    .map((l) => { const x = { ...l, id: l.id || uid(), o: Number.isFinite(l.o) ? l.o : tzo(l.t), triggers: trigList(l) }; delete x.trigger; return x; });
  out.cravings = (Array.isArray(s.cravings) ? s.cravings : []).filter((c) => isObj(c) && c.start > 0)
    .map((c) => { const x = { ...c, triggers: trigList(c) }; delete x.trigger; return x; });
  out.ifthen = (Array.isArray(s.ifthen) ? s.ifthen : []).filter((p) => isObj(p) && p.trigger && p.action);
  out.days = {};
  if (isObj(s.days)) for (const [k, v] of Object.entries(s.days)) {
    if (!isKey(k) || !isObj(v)) continue;
    // Older "Event / late" days become the usual kind plus a Party / social tag.
    const tags = Array.isArray(v.tags) ? v.tags.filter((t) => DAY_TAGS[t]) : (v.type === 'event' ? ['social'] : undefined);
    out.days[k] = { ...v, type: DAY_TYPES[v.type] ? v.type : undefined, tags, wake: isHM(v.wake) ? v.wake : undefined, sleep: isHM(v.sleep) ? v.sleep : undefined };
    delete out.days[k].mood;
  }
  const p = s.plan;
  out.plan = isObj(p) && isKey(p.start) && isKey(p.quitDate) && isObj(p.base) ? { ...p, tagMult: isObj(p.tagMult) ? p.tagMult : {} } : null;
  if (!isObj(out.meta.dismissed)) out.meta.dismissed = {};
  if (!isObj(out.meta.readiness)) out.meta.readiness = {};
  out.notes = typeof s.notes === 'string' ? s.notes : '';
  return out;
}
function load() {
  const raw = localStorage.getItem(KEY);
  if (!raw) return defaultState();
  try {
    return sanitize(JSON.parse(raw));
  } catch (e) {
    // Never overwrite data we couldn't read: park it so it can be recovered.
    console.error('Load failed', e);
    try { localStorage.setItem(KEY + '.corrupt', raw); } catch (e2) { /* full */ }
    return defaultState();
  }
}
// Keep one copy of the previous data before anything destructive (restore / erase).
function snapshot() { try { const cur = localStorage.getItem(KEY); if (cur) localStorage.setItem(KEY + '.prev', cur); } catch (e) { /* full */ } }
let S; // loaded at startup, after every helper below is defined
function save() {
  try { localStorage.setItem(KEY, JSON.stringify(S)); }
  catch (e) { toast('Could not save. Storage may be full.'); }
}
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

// ---------- time helpers ----------
const pad = (n) => String(n).padStart(2, '0');
const fmtKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const keyToDate = (k) => { const [y, m, d] = k.split('-').map(Number); return new Date(y, m - 1, d); };
// Timezone-safe days. Each log stores the UTC offset it was logged in (l.o), so a
// pouch at 6pm in New York stays a 6pm pouch on that day even after you fly abroad.
// "Wall" dates hold local clock time in their UTC fields; read them with getUTC*.
const tzo = (ts) => new Date(ts).getTimezoneOffset();
const wall = (ts, o = tzo(ts)) => new Date(ts - o * 60000);
function dayKey(ts, o) {
  const w = wall(ts, o);
  // Before the rollover hour (by the clock, so DST can't shift it) = previous day.
  if (w.getUTCHours() < S.settings.rollover) w.setUTCDate(w.getUTCDate() - 1);
  return `${w.getUTCFullYear()}-${pad(w.getUTCMonth() + 1)}-${pad(w.getUTCDate())}`;
}
const logKey = (l) => dayKey(l.t, l.o);
const logHour = (l) => wall(l.t, l.o).getUTCHours();
const fmtLogTime = (l) => wall(l.t, l.o).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
const todayKey = () => dayKey(Date.now());
const addDays = (k, n) => { const d = keyToDate(k); d.setDate(d.getDate() + n); return fmtKey(d); };
const diffDays = (a, b) => Math.round((keyToDate(b) - keyToDate(a)) / DAY);
const toMin = (hhmm) => { const [h, m] = String(hhmm || '0:0').split(':').map(Number); return h * 60 + (m || 0); };
const fromMin = (m) => { m = ((m % 1440) + 1440) % 1440; return `${pad(Math.floor(m / 60))}:${pad(m % 60)}`; };
function timeOnDay(k, hhmm) {
  const d = keyToDate(k);
  const [h, m] = hhmm.split(':').map(Number);
  if (h < S.settings.rollover) d.setDate(d.getDate() + 1);
  d.setHours(h, m || 0, 0, 0);
  return d.getTime();
}
const dayStartMs = (k) => { const d = keyToDate(k); d.setHours(S.settings.rollover, 0, 0, 0); return d.getTime(); };
const fmtTime = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const fmtHM = (hhmm) => { const d = new Date(2000, 0, 1); d.setHours(...hhmm.split(':').map(Number)); return fmtTime(d.getTime()); };
function fmtDur(ms) {
  ms = Math.max(0, ms);
  const m = Math.round(ms / 60000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}
const fmtSec = (s) => `${Math.floor(s / 60)}:${pad(Math.floor(s % 60))}`;
function labelDay(k) {
  const t = todayKey();
  if (k === t) return 'Today';
  if (k === addDays(t, -1)) return 'Yesterday';
  return keyToDate(k).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}
const shortDate = (k) => keyToDate(k).toLocaleDateString([], { month: 'short', day: 'numeric' });
const toLocalInput = (ms) => { const d = new Date(ms); return `${fmtKey(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`; };

// ---------- misc helpers ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sum = (a) => a.reduce((x, y) => x + y, 0);
const avg = (a) => (a.length ? sum(a) / a.length : 0);
const median = (a) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const round1 = (x) => Math.round(x * 10) / 10;
const money = (x) => '$' + (Math.round(x * 100) / 100).toFixed(2);
// The iPhone number pad makes it easy to drop the decimal point: "649" for $6.49.
// No can costs $100+, so a whole number that big is read as cents.
const fixPrice = (x) => { x = Number(x); if (!(x > 0)) return null; return (x >= 100 && Number.isInteger(x)) ? x / 100 : x; };
const pricePerPouch = () => (S.settings.pricePerCan && S.settings.pouchesPerCan) ? S.settings.pricePerCan / S.settings.pouchesPerCan : null;
// One line that shows what the price settings work out to, so a typo is obvious.
function priceNote(price, ppc) {
  const typed = parseFloat(price); price = fixPrice(typed); ppc = parseInt(ppc, 10) || 15;
  if (!price) return 'Leave blank to skip money stats.';
  const fixed = price !== typed ? `Reading ${typed} as ${money(price)}. ` : '';
  const per = price / ppc;
  const base = fixed + `${money(price)} a can ÷ ${ppc} pouches = <b>${money(per)} a pouch</b>.`;
  return per > 2 ? base + ' <span style="color:#e76624">That looks high. Enter the price of one can, not a roll or a carton.</span>' : base;
}
const isStandalone = () => window.navigator.standalone === true || window.matchMedia('(display-mode: standalone)').matches;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

// ---------- data access ----------
function logsByDay() {
  const m = new Map();
  for (const l of S.logs) {
    const k = logKey(l);
    if (!m.has(k)) m.set(k, []);
    m.get(k).push(l);
  }
  for (const a of m.values()) a.sort((x, y) => x.t - y.t);
  return m;
}
const logsFor = (k) => S.logs.filter((l) => logKey(l) === k).sort((a, b) => a.t - b.t);
// Your usual plan for a date, from the usual week (or Travel while away).
function templateFor(k) {
  const s = S.settings;
  const w = s.week[keyToDate(k).getDay()];
  const away = s.awayUntil && k <= s.awayUntil && k >= (s.awayFrom || k);
  return { type: away ? 'travel' : w.kind, wake: w.wake, sleep: w.sleep, tags: away ? [] : [...w.tags] };
}
const defaultType = (k) => templateFor(k).type;
const quantile = (a, q) => { if (!a.length) return null; const s = [...a].sort((x, y) => x - y); const i = (s.length - 1) * q; const lo = Math.floor(i), hi = Math.ceil(i); return s[lo] + (s[hi] - s[lo]) * (i - lo); };
// What a day actually looks like: a check-in for that date overrides the usual week.
function dayInfo(k) {
  const r = S.days[k] || {};
  const t = templateFor(k);
  return {
    type: r.type || t.type,
    wake: r.wake || t.wake,
    sleep: r.sleep || t.sleep,
    tags: Array.isArray(r.tags) ? r.tags : t.tags,
    wd: r.wd,
    checked: !!r.checked
  };
}
const tagLabel = (tags) => tags.map((t) => DAY_TAGS[t] ? DAY_TAGS[t].ico + ' ' + DAY_TAGS[t].label : '').filter(Boolean).join(', ');
function wakeSleep(k) {
  const info = dayInfo(k);
  // Up before the rollover hour (early flight): the day starts at rollover, not tomorrow.
  const wake = toMin(info.wake) < S.settings.rollover * 60 ? dayStartMs(k) : timeOnDay(k, info.wake);
  let sleep = timeOnDay(k, info.sleep);
  if (sleep <= wake) sleep += DAY;
  return { wake, sleep };
}
function firstLogKey() {
  if (!S.logs.length) return null;
  return S.logs.map(logKey).sort()[0];
}
function avgPouchMg() {
  const recent = [...S.logs].sort((a, b) => b.t - a.t).slice(0, 40);
  return recent.length ? avg(recent.map((l) => l.mg)) : Math.max(...S.settings.strengths);
}

// ---------- phases & plan math ----------
function phase(k = todayKey(), plan = S.plan) {
  if (!plan) return 'baseline';
  if (k >= plan.quitDate) return 'quit';
  if (k >= plan.start) return 'taper';
  return 'baseline';
}

// Baseline from logged days before endKey (exclusive), split by kind of day and by
// what was on the day. Unlogged, un-checked-in days are left out (probably forgotten).
function computeBaseline(endKey = todayKey()) {
  const first = firstLogKey();
  const res = { days: 0, skipped: 0, byType: {}, byTag: {}, list: [], mgAll: 0, pouchesAll: 0, lo: null, hi: null, firstGapMin: null, start: first };
  if (!first || first >= endKey) return res;
  const m = logsByDay();
  const per = { work: [], off: [], travel: [] }, plain = { work: [], off: [], travel: [] };
  const all = [], pouches = [], gaps = [];
  for (let k = first; k < endKey; k = addDays(k, 1)) {
    const ls = m.get(k) || [];
    if (!ls.length && !(S.days[k] && S.days[k].checked)) { res.skipped++; continue; }
    const mg = sum(ls.map((l) => l.mg));
    const info = dayInfo(k);
    per[info.type].push(mg);
    if (!info.tags.length) plain[info.type].push(mg);
    res.list.push({ k, type: info.type, tags: info.tags, mg });
    all.push(mg);
    pouches.push(ls.length);
    if (ls.length) gaps.push((ls[0].t - wakeSleep(k).wake) / 60000);
  }
  res.days = all.length;
  for (const t in per) res.byType[t] = { n: per[t].length, mg: avg(per[t]), lo: quantile(per[t], 0.25), hi: quantile(per[t], 0.75), plainN: plain[t].length, plainMg: avg(plain[t]) };
  for (const tag in DAY_TAGS) {
    const xs = res.list.filter((d) => d.tags.includes(tag)).map((d) => d.mg);
    if (xs.length) res.byTag[tag] = { n: xs.length, mg: avg(xs) };
  }
  res.mgAll = avg(all);
  res.lo = quantile(all, 0.25);
  res.hi = quantile(all, 0.75);
  res.pouchesAll = avg(pouches);
  const g = median(gaps.filter((x) => x > -120));
  res.firstGapMin = g == null ? null : Math.round(g);
  return res;
}

// Budget base per kind of day, preferring "plain" days (nothing special on) so that
// Friday game nights don't inflate every other workday.
function baseFromBaseline(b, manualMg) {
  const all = b.days >= 3 ? b.mgAll : (manualMg || b.mgAll || 30);
  const pick = (t) => { const x = b.byType[t]; if (!x) return null; if (x.plainN >= 3) return x.plainMg; return x.n >= 2 ? x.mg : null; };
  const work = pick('work') ?? all;
  const off = pick('off') ?? all;
  const travel = pick('travel') ?? off;
  return { work: round1(work), off: round1(off), travel: round1(travel) };
}
// How much each activity moves your use, learned from your own days (needs 2+ days
// with that tag); otherwise the starting guess in DAY_TAGS.
function learnTagMult(b, base) {
  const out = {};
  for (const tag in DAY_TAGS) {
    const ratios = b.list.filter((d) => d.tags.includes(tag) && base[d.type] > 0)
      .map((d) => d.mg / base[d.type] / tagMultOf(d.tags.filter((x) => x !== tag), {}));
    out[tag] = ratios.length >= 2 ? Math.round(clamp(median(ratios), 0.8, 1.8) * 100) / 100 : DAY_TAGS[tag].mult;
  }
  return out;
}
function tagMultOf(tags, learned) {
  let m = 1;
  for (const t of tags) if (DAY_TAGS[t]) m *= (learned && learned[t]) || DAY_TAGS[t].mult;
  return clamp(m, 0.6, 1.8);
}

function taperFraction(plan, k) {
  const D = Math.max(1, diffDays(plan.start, plan.quitDate));
  const i = diffDays(plan.start, k);
  const x = clamp((i + 1) / D, 0, 1);
  if (plan.method === 'date') return 1;
  if (plan.method === 'custom') return 1 - 0.75 * x;
  // step-down: 50% by halfway (end of week 1), 25% by the last day (end of week 2)
  return x <= 0.5 ? 1 - x : 0.5 - (x - 0.5) * 0.5;
}
function rawBudget(plan, k, type) {
  return (plan.base[type] ?? plan.base.off) * taperFraction(plan, k);
}
// Awake minutes between two clock times; bedtime after midnight wraps.
function awakeMin(wake, sleep) {
  const d = ((toMin(sleep) - toMin(wake)) % 1440 + 1440) % 1440;
  return d || 960;
}
// Longer days carry more cravings: if today's hours differ from your usual for this
// weekday, scale by waking hours, within ±30%.
function hoursRatio(k) {
  const r = S.days[k];
  if (!r || !r.checked) return 1;
  const info = dayInfo(k), t = templateFor(k);
  return clamp(awakeMin(info.wake, info.sleep) / awakeMin(t.wake, t.sleep), 0.7, 1.3);
}
// The day as planned in your usual week (your normal Friday night is part of the plan).
function templateRaw(plan, k) {
  const t = templateFor(k);
  return rawBudget(plan, k, t.type) * tagMultOf(t.tags, plan.tagMult);
}
// The day as it actually is (check-in kind, activities and hours).
function dayRaw(plan, k) {
  const info = dayInfo(k);
  const mult = clamp(tagMultOf(info.tags, plan.tagMult) * hoursRatio(k), 0.5, 1.8);
  return rawBudget(plan, k, info.type) * mult;
}
// A day's mg budget: null = no cap (baseline), 0 once quit.
// mode 'template' = the usual-week budget for that date (plan previews).
function budgetFor(k, plan = S.plan, mode) {
  const ph = phase(k, plan);
  if (ph === 'baseline') return null;
  if (ph === 'quit') return 0;
  if (mode === 'template') return Math.max(3, Math.round(templateRaw(plan, k) / 3) * 3);
  let raw = dayRaw(plan, k);
  // Unplanned big days borrow: anything above your usual for that weekday is paid back
  // over the next 6 days, so the week still goes down. Your routine isn't charged.
  for (let j = 1; j <= 6; j++) {
    const kj = addDays(k, -j);
    if (kj < plan.start) break;
    const extra = dayRaw(plan, kj) - templateRaw(plan, kj);
    if (extra > 0) raw -= extra / 6;
  }
  return Math.max(3, Math.round(raw / 3) * 3);
}
// Weekly flex: a small buffer (two of your strongest pouches) for genuinely rough days.
// Going over a day's budget draws it down. It resets every Monday and never rolls over.
function weekStartKey(k) { const dow = (keyToDate(k).getDay() + 6) % 7; return addDays(k, -dow); }
function flexInfo(k = todayKey()) {
  if (phase(k) !== 'taper') return null;
  const total = 2 * Math.max(...S.settings.strengths);
  const m = logsByDay();
  let over = 0;
  for (let j = weekStartKey(k); j <= k; j = addDays(j, 1)) {
    if (phase(j) !== 'taper') continue;
    const used = sum((m.get(j) || []).map((l) => l.mg));
    over += Math.max(0, used - budgetFor(j));
  }
  return { total, used: Math.min(over, total), left: Math.max(0, total - over), beyond: Math.max(0, over - total) };
}
// What usually gets you at this hour, from the last 30 days of tagged logs.
function nowSuggestion() {
  const h = new Date().getHours();
  const from = Date.now() - 30 * DAY;
  const counts = {};
  for (const l of S.logs) {
    if (l.t < from || !trigsOf(l).length) continue;
    const dh = Math.abs(logHour(l) - h);
    if (Math.min(dh, 24 - dh) <= 1) trigsOf(l).forEach((t) => { counts[t] = (counts[t] || 0) + 1; });
  }
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  if (!top) return null;
  const plan = S.ifthen.find((p) => p.trigger === top[0]);
  return { trigger: top[0], action: plan ? plan.action : ACTION_IDEAS[top[0]], mine: !!plan };
}
function firstDelayMin(k, plan = S.plan) {
  if (phase(k, plan) !== 'taper') return 0;
  const week = Math.floor(diffDays(plan.start, k) / 7);
  return Math.min(180, 30 * (week + 1));
}

function todayModel() {
  const k = todayKey();
  const info = dayInfo(k);
  const logs = logsFor(k);
  const used = sum(logs.map((l) => l.mg));
  const ph = phase(k);
  const budget = budgetFor(k);
  const { wake, sleep } = wakeSleep(k);
  const now = Date.now();
  const last = logs.length ? logs[logs.length - 1].t : null;
  const m = { k, info, logs, used, ph, budget, wake, sleep, now, last, nextAt: null, state: 'free', remaining: null };
  if (ph === 'taper') {
    const remaining = budget - used;
    m.remaining = remaining;
    const minS = Math.min(...S.settings.strengths);
    if (remaining < minS) { m.state = 'done'; return m; }
    const per = Math.min(avgPouchMg(), remaining);
    const left = Math.max(1, Math.floor(remaining / per));
    if (!last) {
      m.nextAt = wake + firstDelayMin(k) * 60000;
    } else {
      const interval = Math.max(30 * 60000, (sleep - last) / (left + 1));
      m.nextAt = last + interval;
    }
    m.fitsOnly = remaining < Math.max(...S.settings.strengths) ? minS : null;
    m.state = now >= m.nextAt ? 'ready' : 'wait';
  }
  return m;
}

// Quit-phase numbers.
function quitStats() {
  const p = S.plan;
  if (!p) return null;
  const t = todayKey();
  const m = logsByDay();
  let total = 0, run = 0, runBroken = false;
  // Count finished days only: quit-day morning is day 0, not day 1.
  for (let k = addDays(t, -1); k >= p.quitDate; k = addDays(k, -1)) {
    const has = (m.get(k) || []).length > 0;
    if (!has) total++;
    if (!runBroken) { if (has) runBroken = true; else run++; }
  }
  const quitStart = dayStartMs(p.quitDate);
  const lastAfter = S.logs.filter((l) => l.t >= quitStart).reduce((a, l) => Math.max(a, l.t), 0);
  const lastEver = S.logs.reduce((a, l) => Math.max(a, l.t), 0);
  const since = Date.now() - (lastEver || quitStart);
  const lapses = S.logs.filter((l) => l.t >= quitStart).length;
  const daysSinceQuit = diffDays(p.quitDate, t);
  return { total, run, since, lapses, daysSinceQuit, lastAfter };
}

// ---------- UI state ----------
let tab = 'today';
let waitingSW = null;
let sheetOpen = false;
let draft = null;          // plan builder draft
let insightRange = 30;
let chartSel = null;
let historyLimit = 21;

const $ = (sel, el = document) => el.querySelector(sel);
const app = $('#app');

function toast(msg, actionLabel, onAction, ms = 5000) {
  const root = $('#toast-root');
  root.innerHTML = `<div class="toast"><span>${esc(msg)}</span>${actionLabel ? `<button type="button">${esc(actionLabel)}</button>` : ''}</div>`;
  const b = root.querySelector('button');
  if (b) b.onclick = () => { root.innerHTML = ''; onAction(); };
  clearTimeout(toast._t);
  toast._t = setTimeout(() => { root.innerHTML = ''; }, ms);
}

function openSheet(html, { full = false, onClose } = {}) {
  const root = $('#sheet-root');
  root.innerHTML = `<div class="scrim"><div class="sheet ${full ? 'full' : ''}" role="dialog" aria-modal="true">${full ? '' : '<div class="grab"></div>'}${html}</div></div>`;
  sheetOpen = true;
  const scrim = root.firstElementChild;
  scrim.addEventListener('click', (e) => { if (e.target === scrim && !full) closeSheet(); });
  closeSheet._onClose = onClose;
  return scrim.firstElementChild;
}
function closeSheet() {
  const cb = closeSheet._onClose;
  closeSheet._onClose = null;
  $('#sheet-root').innerHTML = '';
  sheetOpen = false;
  if (cb) cb();
  render();
}

function confirmSheet(title, body, okLabel, onOk, danger = true) {
  const el = openSheet(`<h2>${esc(title)}</h2><p class="muted">${body}</p>
    <div class="grid2 mt2"><button class="btn" data-x="no">Cancel</button>
    <button class="btn ${danger ? 'danger' : 'primary'}" data-x="ok">${esc(okLabel)}</button></div>`);
  el.querySelector('[data-x=no]').onclick = closeSheet;
  el.querySelector('[data-x=ok]').onclick = () => { onOk(); closeSheet(); };
}

// ---------- logging ----------
function logPouch(mg, t = Date.now(), opts = {}) {
  const k = dayKey(t);
  const entry = { id: uid(), t, o: tzo(t), mg: Number(mg), triggers: [] };
  const ph = phase(k);
  if (ph === 'taper' && !opts.backdated && k === todayKey()) {
    const m = todayModel();
    if (m.nextAt && t < m.nextAt - 60000) entry.early = Math.round((m.nextAt - t) / 60000);
  }
  if (ph === 'quit') entry.lapse = true;
  S.logs.push(entry);
  save();
  render();
  if (opts.backdated) { toast(`Added ${mg} mg on ${labelDay(k)}`); return entry; }
  if (entry.lapse) { lapseSheet(entry); return entry; }
  toast(`Logged ${mg} mg${entry.early ? ` · ${entry.early}m early` : ''}`, 'Undo', () => {
    S.logs = S.logs.filter((l) => l.id !== entry.id); save(); render();
  });
  triggerSheet(entry);
  return entry;
}

function triggerChips(selected = []) {
  return `<p class="tiny faint" style="margin:4px 0 6px">Tap all that apply.</p><div class="chips">${TRIGGERS.map((t) => `<button class="chip ${selected.includes(t) ? 'on' : ''}" data-trig="${esc(t)}">${esc(t)}</button>`).join('')}</div>`;
}

function triggerSheet(entry) {
  const el = openSheet(`<h2>What's going on?</h2><p class="muted small">Optional. Tagging triggers is how the app finds your patterns.</p>
    ${triggerChips(trigsOf(entry))}
    <div id="trig-plan"></div>
    <button class="btn block ghost mt" data-x="done">Skip</button>`);
  const done = $('[data-x=done]', el);
  done.onclick = closeSheet;
  const list = [...trigsOf(entry)];
  bindTrigChips(el, list, () => {
    entry.triggers = [...list];
    const l = S.logs.find((x) => x.id === entry.id);
    if (l) l.triggers = [...list];
    save();
    const plans = S.ifthen.filter((p) => list.includes(p.trigger));
    $('#trig-plan', el).innerHTML = plans.map((plan) => `<div class="banner good mt"><span class="ico">🧭</span><div class="body">Your plan for <b>${esc(plan.trigger)}</b>: ${esc(plan.action)}. Try it next time first.</div></div>`).join('');
    done.textContent = list.length ? 'Done' : 'Skip';
    done.className = list.length ? 'btn block primary mt' : 'btn block ghost mt';
  });
}

function lapseSheet(entry) {
  const qs = quitStats();
  const el = openSheet(`<h2>A slip, not a relapse. Act now.</h2>
    <p>You still have <b>${qs ? qs.total : 0} pouch-free day${qs && qs.total === 1 ? '' : 's'}</b> banked. A slip doesn't erase them.</p>
    <p class="muted small">Honest part: in studies most people who keep slipping drift back to regular use. The next few hours matter. Don't make it "well, today's ruined."</p>
    <h3>What set it off?</h3>
    ${triggerChips(trigsOf(entry))}
    <label class="field"><span>If-then plan for next time (optional)</span>
      <input type="text" id="lapse-plan" placeholder="If that happens again, I will…"></label>
    <div class="card tight small">Want backup? <a href="tel:18007848669">Call 1-800-QUIT-NOW</a> (free coaching) or <a href="sms:88709&body=EXPROGRAM">text EXPROGRAM to 88709</a>.</div>
    <button class="btn primary block mt" data-x="done">Back on track</button>
    <button class="btn ghost block" data-x="oops">That was a mis-tap. Remove it.</button>`);
  const trig = [...trigsOf(entry)];
  $('[data-x=oops]', el).onclick = () => {
    S.logs = S.logs.filter((x) => x.id !== entry.id);
    save(); closeSheet();
    toast('Removed. Still pouch-free.');
  };
  bindTrigChips(el, trig);
  $('[data-x=done]', el).onclick = () => {
    const l = S.logs.find((x) => x.id === entry.id);
    if (l) l.triggers = [...trig];
    const action = $('#lapse-plan', el).value.trim();
    if (action) S.ifthen.push({ id: uid(), trigger: trig[0] || 'Slip', action });
    save();
    closeSheet();
    toast('Logged. Next pouch-free hour starts now.');
  };
}

function customLogSheet(defaultT = Date.now()) {
  const strengths = [...new Set(S.settings.strengths)].sort((a, b) => a - b);
  const el = openSheet(`<h2>Log a pouch</h2>
    <h3>Strength</h3>
    <div class="chips" id="cl-str">${strengths.map((s, i) => `<button class="chip ${i === strengths.length - 1 ? 'on' : ''}" data-mg="${s}">${s} mg</button>`).join('')}</div>
    <label class="field"><span>Or another strength (mg)</span><input type="number" inputmode="decimal" min="0.5" max="50" step="0.5" id="cl-mg" placeholder="e.g. 4"></label>
    <label class="field"><span>When</span><input type="datetime-local" id="cl-t" value="${toLocalInput(defaultT)}"></label>
    <button class="btn primary block mt" data-x="log">Log it</button>`);
  let mg = strengths[strengths.length - 1];
  el.querySelectorAll('[data-mg]').forEach((b) => b.onclick = () => {
    mg = Number(b.dataset.mg); $('#cl-mg', el).value = '';
    el.querySelectorAll('[data-mg]').forEach((x) => x.classList.toggle('on', x === b));
  });
  $('[data-x=log]', el).onclick = () => {
    const custom = parseFloat($('#cl-mg', el).value);
    const v = custom > 0 ? custom : mg;
    const tv = $('#cl-t', el).value;
    const t = tv ? new Date(tv).getTime() : Date.now();
    if (!(t > 0)) { toast('Pick a valid time'); return; }
    if (t > Date.now() + 60000) { toast("Can't log in the future"); return; }
    closeSheet();
    const backdated = Math.abs(Date.now() - t) > 5 * 60000;
    logPouch(v, t, { backdated });
  };
}

function editLogSheet(id) {
  const l = S.logs.find((x) => x.id === id);
  if (!l) return;
  const el = openSheet(`<h2>Edit entry</h2>
    <div class="grid2">
      <label class="field"><span>Strength (mg)</span><input type="number" inputmode="decimal" min="0.5" max="50" step="0.5" id="el-mg" value="${l.mg}"></label>
      <label class="field"><span>When</span><input type="datetime-local" id="el-t" value="${toLocalInput(l.t)}"></label>
    </div>
    <h3>What was going on</h3>${triggerChips(trigsOf(l))}
    <div class="grid2 mt2"><button class="btn danger" data-x="del">Delete</button><button class="btn primary" data-x="save">Save</button></div>`);
  const trig = [...trigsOf(l)];
  bindTrigChips(el, trig);
  $('[data-x=del]', el).onclick = () => {
    const copy = { ...l };
    S.logs = S.logs.filter((x) => x.id !== id); save(); closeSheet();
    toast('Entry deleted', 'Undo', () => { S.logs.push(copy); save(); render(); });
  };
  $('[data-x=save]', el).onclick = () => {
    const mg = parseFloat($('#el-mg', el).value);
    const t = new Date($('#el-t', el).value).getTime();
    if (!(mg > 0) || !(t > 0)) { toast('Check the strength and time'); return; }
    if (t > Date.now() + 60000) { toast("Can't set a time in the future"); return; }
    if (t !== l.t) l.o = tzo(t);
    l.mg = mg; l.t = t; l.triggers = [...trig];
    save(); closeSheet();
  };
}

// ---------- check-in ----------
function checkinSheet(k = todayKey(), startEditing = false) {
  const info = dayInfo(k);
  const tpl = templateFor(k);
  const dow = keyToDate(k).getDay();
  const dayName = DAY_NAMES[dow];
  let type = info.type, wake = info.wake, sleep = info.sleep, tags = [...info.tags], wd = info.wd;
  let editing = startEditing || info.checked || k !== todayKey();
  let makeUsual = false;
  const inQuit = phase(k) === 'quit';
  const lateOf = (n) => fromMin(toMin(tpl.sleep) + n);
  const sleepChoice = () => (sleep === tpl.sleep ? 'normal' : sleep === lateOf(120) ? 'late' : sleep === lateOf(240) ? 'vlate' : 'custom');
  const summary = (t) => `${DAY_TYPES[t.type].ico} ${DAY_TYPES[t.type].label} · ${fmtHM(t.wake)}–${fmtHM(t.sleep)}${t.tags.length ? ' · ' + esc(tagLabel(t.tags)) : ''}`;
  const el = openSheet(`<h2>${k === todayKey() ? 'How does today look?' : 'Day details: ' + esc(labelDay(k))}</h2><div id="ci-body"></div>`);
  const body = $('#ci-body', el);
  const risky = () => tags.some((t) => ['drink', 'social', 'game', 'stress'].includes(t));
  const wdChips = () => (inQuit ? `<h3>Withdrawal yesterday</h3><div class="chips">${Object.entries(WD).map(([v, l]) => `<button class="chip ${wd === v ? 'on' : ''}" data-wd="${v}">${l}</button>`).join('')}</div>` : '');
  function draw() {
    if (!editing) {
      body.innerHTML = `
        <div class="card tight accent"><div class="small muted">Your usual ${dayName}</div><div>${summary(tpl)}</div></div>
        ${wdChips()}
        <button class="btn primary block mt" data-x="usual">Yep, usual ${dayName}</button>
        <button class="btn block mt" data-x="edit">Something's different today</button>`;
      $('[data-x=usual]', body).onclick = () => {
        S.days[k] = { type: tpl.type, wake: tpl.wake, sleep: tpl.sleep, tags: [...tpl.tags], wd, checked: true };
        save(); closeSheet();
      };
      $('[data-x=edit]', body).onclick = () => { editing = true; draw(); };
    } else {
      body.innerHTML = `
        <p class="tiny faint">Usual ${dayName}: ${summary(tpl)}</p>
        <h3>Kind of day</h3>
        <div class="chips">${Object.entries(DAY_TYPES).map(([t, d]) => `<button class="chip ${type === t ? 'on' : ''}" data-type="${t}">${d.ico} ${d.label}</button>`).join('')}</div>
        <h3>What's on today?</h3>
        <div class="chips">${Object.entries(DAY_TAGS).map(([t, d]) => `<button class="chip ${tags.includes(t) ? 'on' : ''}" data-tag="${t}">${d.ico} ${d.label}</button>`).join('')}</div>
        <div class="grid2 mt">
          <label class="field"><span>Up at</span><input type="time" id="ci-wake" value="${wake}"></label>
          <label class="field"><span>Bed around</span><input type="time" id="ci-sleep" value="${sleep}"></label>
        </div>
        <div class="seg" id="ci-late">
          <button data-late="normal" class="${sleepChoice() === 'normal' ? 'on' : ''}">Usual</button>
          <button data-late="late" class="${sleepChoice() === 'late' ? 'on' : ''}">Late (+2h)</button>
          <button data-late="vlate" class="${sleepChoice() === 'vlate' ? 'on' : ''}">Very late (+4h)</button>
        </div>
        ${wdChips()}
        ${phase(k) === 'taper' ? '<p class="small muted mt">Your usual week is already built into the plan. Anything bigger than usual is paid back over the next 6 days, so the week still goes down.</p>' : ''}
        ${inQuit && risky() ? '<p class="small muted mt">High-risk day. Decide now what you\'ll do when it hits (see your if-then plans) and keep the craving timer handy.</p>' : ''}
        <label class="row mt"><input type="checkbox" id="ci-usual" ${makeUsual ? 'checked' : ''}><span class="small">Make this my usual ${dayName}</span></label>
        <button class="btn primary block mt" data-x="save">Save</button>`;
      body.querySelectorAll('[data-type]').forEach((b) => b.onclick = () => {
        type = b.dataset.type;
        body.querySelectorAll('[data-type]').forEach((x) => x.classList.toggle('on', x.dataset.type === type));
      });
      body.querySelectorAll('[data-tag]').forEach((b) => b.onclick = () => {
        const t = b.dataset.tag;
        tags = tags.includes(t) ? tags.filter((x) => x !== t) : [...tags, t];
        b.classList.toggle('on', tags.includes(t));
      });
      body.querySelectorAll('[data-late]').forEach((b) => b.onclick = () => {
        sleep = b.dataset.late === 'late' ? lateOf(120) : b.dataset.late === 'vlate' ? lateOf(240) : tpl.sleep;
        $('#ci-sleep', body).value = sleep;
        body.querySelectorAll('[data-late]').forEach((x) => x.classList.toggle('on', x.dataset.late === sleepChoice()));
      });
      $('#ci-wake', body).onchange = (e) => { wake = e.target.value || wake; };
      $('#ci-sleep', body).onchange = (e) => {
        // Update in place: redrawing would close the iOS time wheel mid-scroll.
        sleep = e.target.value || sleep;
        body.querySelectorAll('[data-late]').forEach((x) => x.classList.toggle('on', x.dataset.late === sleepChoice()));
      };
      $('#ci-usual', body).onchange = (e) => { makeUsual = e.target.checked; };
      $('[data-x=save]', body).onclick = () => {
        S.days[k] = { type, wake, sleep, tags, wd, checked: true };
        if (makeUsual) S.settings.week[dow] = { kind: type, wake, sleep, tags: [...tags] };
        save(); closeSheet();
        if (makeUsual) toast(`Saved as your usual ${dayName}`);
      };
    }
    body.querySelectorAll('[data-wd]').forEach((b) => b.onclick = () => {
      wd = wd === b.dataset.wd ? undefined : b.dataset.wd;
      body.querySelectorAll('[data-wd]').forEach((x) => x.classList.toggle('on', x.dataset.wd === wd));
    });
  }
  draw();
}

// ---------- craving tool ----------
function cravingSheet() {
  const start = Date.now();
  const mine = S.cravings.filter((c) => c.outcome === 'passed' && c.end);
  const typical = mine.length >= 3 ? median(mine.map((c) => (c.end - c.start) / 1000)) : null;
  const trig = [];
  const el = openSheet(`
    <div class="row spread"><span class="title muted small">CRAVING</span><button class="btn sm ghost" data-x="cancel">Close</button></div>
    <div class="crave-timer" id="cr-t">0:00</div>
    <p class="center muted small">${typical ? `Your cravings usually pass in about <b>${fmtSec(typical)}</b> (${mine.length} logged).` : 'Ride it out and see how long it lasts. The app learns your typical craving length.'}</p>
    <div class="breath" id="cr-b">Breathe in</div>
    ${S.settings.why ? `<div class="card tight accent"><div class="small muted">Your why</div><div>${esc(S.settings.why)}</div></div>` : ''}
    ${S.ifthen.length ? `<div class="card tight"><div class="small muted">Your if-then plans</div><ul class="list">${S.ifthen.map((p) => `<li class="small"><span><b>If ${esc(p.trigger)}</b> → ${esc(p.action)}</span></li>`).join('')}</ul></div>` : ''}
    <div class="card tight">
      <div class="small muted">Things to try</div>
      <ul class="list small">
        <li><span class="grow">Delay: tell yourself "not for 10 minutes," then decide again.</span><span class="tag common">common advice</span></li>
        <li><span class="grow">Move: a 5–10 min walk, stairs, push-ups.</span><span class="tag some">some evidence</span></li>
        <li><span class="grow">Keep your mouth busy: gum, seeds, water, mints.</span><span class="tag common">common advice</span></li>
        <li><span class="grow">Swap the ritual: a nicotine-free pouch scratches the habit without feeding the dependence. Use it as a bridge, not forever.</span><span class="tag common">common advice</span></li>
        <li><span class="grow">Nicotine gum or lozenge in place of a pouch. Ask your doctor first.</span><span class="tag some">some evidence</span></li>
        <li><span class="grow">Use your if-then plan for this trigger.</span><span class="tag some">some evidence</span></li>
        <li><span class="grow">Talk to a coach: <a href="tel:18007848669">1-800-QUIT-NOW</a></span><span class="tag proven">proven</span></li>
      </ul>
    </div>
    <h3>What triggered it? (optional)</h3>
    ${triggerChips()}
    <div class="grid2 mt2">
      <button class="btn" data-x="used">I'm having one</button>
      <button class="btn primary" data-x="passed">It passed 💪</button>
    </div>`, { full: true, onClose: () => { clearInterval(timer); } });
  const tEl = $('#cr-t', el), bEl = $('#cr-b', el);
  const timer = setInterval(() => { tEl.textContent = fmtSec((Date.now() - start) / 1000); }, 500);
  // Matches the 10s CSS animation: 4s in, 6s out.
  let inhale = true;
  const cycle = () => { bEl.textContent = inhale ? 'Breathe in' : 'Breathe out'; };
  let bt;
  const step = () => { cycle(); bt = setTimeout(() => { inhale = !inhale; step(); }, inhale ? 4000 : 6000); };
  step();
  const prevClose = closeSheet._onClose;
  closeSheet._onClose = () => { clearTimeout(bt); if (prevClose) prevClose(); };
  bindTrigChips(el, trig);
  $('[data-x=cancel]', el).onclick = closeSheet;
  $('[data-x=passed]', el).onclick = () => {
    const end = Date.now();
    S.cravings.push({ id: uid(), start, end, outcome: 'passed', triggers: [...trig] });
    save(); closeSheet();
    toast(`Rode it out in ${fmtSec((end - start) / 1000)}. That's one less. 💪`);
  };
  $('[data-x=used]', el).onclick = () => {
    S.cravings.push({ id: uid(), start, end: Date.now(), outcome: 'used', triggers: [...trig] });
    save(); closeSheet();
    strengthPickSheet(trig);
  };
}

function strengthPickSheet(trig) {
  const strengths = [...new Set(S.settings.strengths)].sort((a, b) => a - b);
  const el = openSheet(`<h2>Which one?</h2>
    <div class="grid2">${strengths.map((s) => `<button class="btn" data-mg="${s}">${s} mg</button>`).join('')}</div>
    <p class="small muted mt">${strengths.length > 1 ? `If you're going to have one, the ${strengths[0]} mg keeps more of today's budget.` : ''}</p>
    <button class="btn ghost block" data-x="no">Actually, never mind</button>`);
  el.querySelectorAll('[data-mg]').forEach((b) => b.onclick = () => {
    closeSheet();
    const e = logPouch(Number(b.dataset.mg));
    if (trig && trig.length && e) { e.triggers = [...trig]; const l = S.logs.find((x) => x.id === e.id); if (l) l.triggers = [...trig]; save(); }
  });
  $('[data-x=no]', el).onclick = closeSheet;
}

// ---------- readiness (pre-quit-day rescue) ----------
function readinessDue() {
  const p = S.plan;
  if (!p || phase() !== 'taper') return null;
  const d = diffDays(todayKey(), p.quitDate);
  const mark = [7, 3, 1].find((x) => d <= x && d > (x === 7 ? 3 : x === 3 ? 1 : 0));
  if (!mark) return null;
  const id = `${p.quitDate}:${mark}`;
  return S.meta.readiness[id] ? null : { id, days: d };
}
function readinessSheet(r) {
  const p = S.plan;
  const el = openSheet(`<h2>Quit day is in ${r.days} day${r.days === 1 ? '' : 's'}</h2>
    <p class="muted small">This is the exact point where most people drift off plan: not on quit day, but the week before. Checking in now is the fix.</p>
    <h3>How ready do you feel?</h3>
    <div class="seg" id="rd">${[1, 2, 3, 4, 5].map((n) => `<button data-n="${n}">${n}</button>`).join('')}</div>
    <p class="tiny faint row spread"><span>Not at all</span><span>Ready</span></p>
    <div id="rd-more"></div>`);
  el.querySelectorAll('[data-n]').forEach((b) => b.onclick = () => {
    const n = Number(b.dataset.n);
    el.querySelectorAll('[data-n]').forEach((x) => x.classList.toggle('on', x === b));
    S.meta.readiness[r.id] = n; save();
    const canMove = (S.meta.quitMoves || 0) < 1;
    $('#rd-more', el).innerHTML = n >= 4
      ? `<div class="banner good mt"><span class="ico">✅</span><div class="body">Good. Keep the date: <b>${esc(labelDay(p.quitDate))}</b>. Pick your toughest trigger and make an if-then plan for it today.</div></div>
         <button class="btn primary block mt" data-x="ok">Keep the date</button>`
      : `<p class="mt">Feeling unready is normal and doesn't mean you should wait. In the big trial, people who stuck to their quit day did better, and cutting down first didn't make quit week any easier.</p>
         <ul class="small">
           <li>Line up support: <a href="tel:18007848669">1-800-QUIT-NOW</a> or <a href="sms:88709&body=EXPROGRAM">text EXPROGRAM to 88709</a>.</li>
           <li>Ask your doctor about medication for quit day (varenicline has the best evidence for smokeless).</li>
           <li>Write if-then plans for your top 2 triggers.</li>
         </ul>
         <button class="btn primary block mt" data-x="ok">Keep the date (recommended)</button>
         ${canMove ? '<div class="row mt"><select id="rd-n" class="grow">' + [1, 2, 3, 4, 5, 6, 7].map((d) => `<option value="${d}">Move by ${d} day${d > 1 ? 's' : ''}</option>`).join('') + '</select><button class="btn" data-x="move">Move once</button></div><p class="tiny faint">You can move it one time. After that the date is locked.</p>' : '<p class="small faint">You already moved the date once. It\'s locked now.</p>'}`;
    $('[data-x=ok]', el).onclick = closeSheet;
    const mv = $('[data-x=move]', el);
    if (mv) mv.onclick = () => {
      const n2 = Number($('#rd-n', el).value);
      p.quitDate = addDays(p.quitDate, n2);
      S.meta.quitMoves = (S.meta.quitMoves || 0) + 1;
      save(); closeSheet();
      toast(`Quit day moved to ${labelDay(p.quitDate)}. This one's locked.`);
    };
  });
}

// ---------- banners ----------
function dismissed(id) { return S.meta.dismissed[id] === todayKey() || S.meta.dismissed[id] === 'forever'; }
function banners(m) {
  const out = [];
  const t = todayKey();
  if (waitingSW) out.push({ id: 'upd', cls: 'good', ico: '⬆️', html: 'A new version of Last Can is ready.', act: '<button class="btn sm primary" data-a="apply-update">Update now</button>', sticky: true });
  if (isIOS() && !isStandalone()) out.push({ id: 'install', cls: 'warn', ico: '📲', html: 'Install it: tap <b>Share</b> → <b>Add to Home Screen</b>. Then it works offline like a normal app. Install before you start logging: data logged here in Safari does <b>not</b> carry over to the installed app.', act: '<button class="btn sm" data-a="go" data-tab="more">How</button>' });
  if (m.ph === 'baseline') {
    const b = computeBaseline(t);
    const days = b.days;
    if (!S.logs.length) out.push({ id: 'start', cls: 'good', ico: '👋', html: '<b>Baseline week.</b> Log every pouch, no limits yet. A tap on 3 or 6 is all it takes. The app is learning your real pattern.', sticky: true });
    else if (days < 7) out.push({ id: 'base', ico: '📊', html: `Baseline day ${days + 1}. Keep logging normally. Your plan will be built from at least 7 days of real data.`, sticky: true });
    else if (!S.plan) out.push({ id: 'ready', cls: 'good', ico: '🗺️', html: `You have ${days} days of data. Build your taper plan when you're ready (ideally around your doctor visit).`, act: '<button class="btn sm primary" data-a="go" data-tab="plan">Build plan</button>' });
    if (S.plan && t < S.plan.start) out.push({ id: 'starts', ico: '🗓️', html: `Your taper starts <b>${esc(labelDay(S.plan.start))}</b>.`, sticky: true });
  }
  if (m.ph === 'taper') {
    const dq = diffDays(t, S.plan.quitDate);
    if (m.used > m.budget) {
      const fx = flexInfo();
      out.push(fx && fx.beyond === 0
        ? { id: 'over', cls: 'warn', ico: '🪫', html: `${round1(m.used - m.budget)} mg over today's budget, covered by your weekly flex (${round1(fx.left)} mg left this week). That's what it's for. Try the craving timer before the next one.`, sticky: true }
        : { id: 'over', cls: 'bad', ico: '⚠️', html: `Past today's budget${fx ? ' and this week\'s flex' : ''}. No reset, no shame. Tomorrow's plan doesn't change. Try the craving timer before the next one.`, sticky: true });
    }
    const r = readinessDue();
    if (r) out.push({ id: 'rd', cls: 'warn', ico: '🎯', html: `Quit day is in <b>${r.days} day${r.days === 1 ? '' : 's'}</b>. Quick readiness check?`, act: '<button class="btn sm primary" data-a="readiness">Check in</button>', sticky: true });
    else if (dq <= 7) out.push({ id: 'qd', ico: '🎯', html: `Quit day: <b>${esc(labelDay(S.plan.quitDate))}</b> (${dq} day${dq === 1 ? '' : 's'}).`, sticky: true });
  }
  if (m.ph === 'quit') {
    const q = quitStats();
    const marks = [1, 2, 3, 7, 14, 21, 30, 45, 60, 90, 120, 150, 180, 365];
    if (q && marks.includes(q.run) && (m.logs.length === 0)) out.push({ id: 'ms' + q.run, cls: 'good', ico: '🏆', html: `<b>${q.run} day${q.run === 1 ? '' : 's'} pouch-free.</b> ${q.run >= 30 ? 'That\'s a real habit change.' : q.run >= 7 ? 'The worst of withdrawal is usually behind you now.' : 'The first days are the hardest. You\'re doing it.'}` });
  }
  if (m.ph === 'baseline' && !S.settings.usual) out.push({ id: 'usual', ico: '✍️', html: 'About how many do you have on a normal day, give or take? Add your estimate and the app will compare it with what you actually log.', act: '<button class="btn sm" data-a="go" data-tab="more">Add it in Settings</button>' });
  // Yesterday has nothing logged and no check-in: forgot, or genuinely pouch-free?
  const y = addDays(t, -1);
  const fl = firstLogKey();
  if (m.ph !== 'quit' && phase(y) !== 'quit' && fl && y >= fl && !logsFor(y).length && !(S.days[y] && S.days[y].checked)) {
    out.push({ id: 'gap', cls: 'warn', ico: '❓', html: '<b>Nothing logged yesterday.</b> Pouch-free, or forgot to log? Until you say, it\'s left out of your averages.', act: '<div class="row wrap"><button class="btn sm primary" data-a="markfree" data-k="' + y + '">Pouch-free 🎉</button><button class="btn sm" data-a="addpast" data-k="' + y + '">Forgot, add them</button></div>', sticky: true });
  }
  const daysSinceBackup = (Date.now() - (S.meta.lastBackup || S.meta.created)) / DAY;
  if (S.logs.length >= 5 && daysSinceBackup > 7) out.push({ id: 'backup', ico: '💾', html: 'It\'s been a week since your last backup. Save one to Files in case the phone resets.', act: '<button class="btn sm" data-a="backup">Back up</button>' });
  return out.filter((b) => b.sticky || !dismissed(b.id));
}
function bannerHTML(list) {
  return list.map((b) => `<div class="banner ${b.cls || ''}"><span class="ico">${b.ico}</span><div class="body">${b.html}${b.act ? `<div class="act">${b.act}</div>` : ''}</div>${b.sticky ? '' : `<button class="x" data-a="dismiss" data-id="${b.id}" aria-label="Dismiss">×</button>`}</div>`).join('');
}

// ---------- views ----------
function ring(frac, color) {
  const r = 92, c = 2 * Math.PI * r;
  const f = clamp(frac, 0, 1);
  return `<svg viewBox="0 0 220 220" aria-hidden="true">
    <circle cx="110" cy="110" r="${r}" fill="none" stroke="#1f2630" stroke-width="16"/>
    <circle cx="110" cy="110" r="${r}" fill="none" stroke="${color}" stroke-width="16" stroke-linecap="round"
      stroke-dasharray="${(c * f).toFixed(1)} ${c.toFixed(1)}" ${f === 0 ? 'stroke-opacity="0"' : ''}/>
  </svg>`;
}

function goalChip() {
  if (!S.settings.goalDate) return '';
  const d = diffDays(todayKey(), S.settings.goalDate);
  if (d < 0) return '';
  return `<span class="chip small" title="Goal">🎂 ${esc(S.settings.goalLabel || 'Goal')} · ${d}d</span>`;
}

function viewToday() {
  const m = todayModel();
  const info = m.info;
  const dt = DAY_TYPES[info.type];
  let hero = '', next = '';
  if (m.ph === 'quit') {
    const q = quitStats();
    const runPct = clamp(q.run / 30, 0, 1);
    hero = `<div class="ringwrap">${ring(runPct, C_SERIES)}<div class="ringcenter"><div class="big num">${q.run}</div><div class="sub">day${q.run === 1 ? '' : 's'} pouch-free</div></div></div>
      <div class="next">Last pouch <b class="num">${fmtDur(q.since)}</b> ago</div>
      <div class="stats mt"><div class="stat"><div class="v">${q.total}</div><div class="l">total free days</div></div>
      <div class="stat"><div class="v">${q.daysSinceQuit + 1}</div><div class="l">days since quit day</div></div>
      <div class="stat"><div class="v">${moneySaved() != null ? money(moneySaved()) : '-'}</div><div class="l">saved</div></div></div>
      ${wantOneCard()}
      ${withdrawalCard(q)}`;
  } else if (m.ph === 'taper') {
    const over = m.used > m.budget;
    const left = Math.max(0, m.budget - m.used);
    const fx = flexInfo();
    const hr = hoursRatio(m.k);
    hero = `<div class="ringwrap">${ring(m.used / m.budget, over ? '#e76624' : C_SERIES)}<div class="ringcenter"><div class="big num">${round1(left)}</div><div class="sub">of ${m.budget} mg left</div></div></div>`;
    if (m.state === 'done') next = `<div class="next">Today's budget is used. <b>Done for today.</b>${fx && fx.left > 0 ? `<br><span class="small">Weekly flex: ${round1(fx.left)} mg, for a genuinely rough moment, not a reflex.</span>` : ''}</div>`;
    else if (m.state === 'ready') next = `<div class="next ready"><b>You're clear for one</b>${m.fitsOnly ? ` (a ${m.fitsOnly} mg fits)` : ''}<br><span class="small">Or wait 10 more minutes and bank it.</span></div>`;
    else next = `<div class="next">Next one OK at <b>${fmtTime(m.nextAt)}</b><br><span class="small num" id="countdown">in ${fmtDur(m.nextAt - m.now)}</span></div>`;
    next += `<p class="center tiny faint">${fx ? `Weekly flex ${round1(fx.left)}/${round1(fx.total)} mg` : ''}${hr > 1.02 ? ` · long day: budget +${Math.round((hr - 1) * 100)}%, paid back over the week` : hr < 0.98 ? ` · short day: budget ${Math.round((hr - 1) * 100)}%` : ''}</p>`;
    if (m.state !== 'ready') next += wantOneCard();
  } else {
    const b = computeBaseline();
    const typ = b.byType[info.type];
    // Until there are 2+ logged days, measure against what you said a normal day looks like.
    const u = S.settings.usual;
    const fromLogs = typ && typ.n >= 2 ? typ.mg : (b.days >= 2 ? b.mgAll : null);
    const ref = fromLogs ?? (u ? u.n * u.mg : null);
    const refLabel = fromLogs != null
      ? `Your usual ${dt.label.toLowerCase()}: ~${round1(fromLogs)} mg`
      : u ? `Your estimate: ~${u.n}${u.pm ? ` ± ${u.pm}` : ''} a day (~${Math.round(u.n * u.mg)} mg)` : '';
    hero = `<div class="ringwrap">${ring(ref ? m.used / ref : 0, C_SERIES)}<div class="ringcenter"><div class="big num">${round1(m.used)}</div><div class="sub">mg today · ${m.logs.length} pouch${m.logs.length === 1 ? '' : 'es'}</div></div></div>`;
    next = `<div class="next">${m.last ? `Last one <b class="num">${fmtDur(m.now - m.last)}</b> ago` : 'Nothing logged yet today'}${refLabel ? `<br><span class="small">${refLabel}</span>` : ''}</div>`;
  }
  // Live pace: what today's rate so far adds up to by bedtime.
  const pc = paceInfo(m);
  if (pc && m.ph !== 'quit') next += `<p class="center small muted">${pc.perHour} per hour so far · on pace for <b>~${pc.projMg} mg</b> (${pc.projN} pouches) by bedtime${m.budget != null ? (pc.projMg > m.budget ? ` <span class="tag common">over budget</span>` : ` <span class="tag proven">on track</span>`) : ''}</p>`;
  const strengths = [...new Set(S.settings.strengths)].sort((a, b) => a - b).slice(0, 2);
  const logLabel = m.ph === 'quit' ? 'slip' : 'log';
  return `
    <div class="topbar"><span class="title">Last Can</span><div class="row">${goalChip()}</div></div>
    <div class="row spread mt">
      <button class="chip ${info.checked ? '' : 'on'}" data-a="checkin">${dt.ico}${info.tags.map((t) => DAY_TAGS[t].ico).join('')} ${dt.label} · ${fmtHM(info.wake)}–${fmtHM(info.sleep)} ✎</button>
      <span class="small muted">${phaseLabel(m.ph)}</span>
    </div>
    ${!info.checked ? `<div class="banner good"><span class="ico">☀️</span><div class="body"><b>Morning check-in.</b> ${m.ph === 'quit' ? '10 seconds: what kind of day it is and how yesterday felt. Flags high-risk days and tracks withdrawal.' : m.ph === 'taper' ? 'One tap if it\'s a usual day, or say what\'s different. It sets today\'s budget and pacing.' : 'One tap if it\'s a usual day, or say what\'s different (stressful, drinking, late night…). It teaches the app what each kind of day does to your use.'}<div class="act"><button class="btn sm primary" data-a="checkin">Check in</button></div></div></div>` : ''}
    ${bannerHTML(banners(m))}
    ${hero}
    ${next}
    <div class="logrow">
      ${strengths.map((s) => `<button class="logbtn" data-a="log" data-mg="${s}">${s}<small>mg ${logLabel}</small></button>`).join('')}
      <button class="logbtn more" data-a="logmore" aria-label="More options">＋</button>
    </div>
    <button class="craving-btn" data-a="craving">🌊 I'm having a craving</button>
    ${m.logs.length ? `<div class="card tight mt"><div class="row spread"><b class="small">Today</b><span class="small muted num">${m.logs.length} · ${round1(m.used)} mg</span></div>
      <ul class="list">${[...m.logs].reverse().map(logRow).join('')}</ul></div>` : ''}
  `;
}

// Shown when a pouch isn't on the table right now: what usually gets you at this
// hour and what you planned to do instead.
function wantOneCard() {
  const s = nowSuggestion();
  const body = s
    ? `Around this time it's usually <b>${esc(s.trigger)}</b>. ${s.mine ? 'Your plan' : 'Try'}: <b>${esc(s.action)}</b>.`
    : 'Delay 10 minutes, drink a glass of water, or take a short walk. Most urges fade if you don\'t feed them.';
  return `<div class="card tight mt"><div class="small muted">Want one now?</div><p class="small">${body}</p>
    <div class="row wrap"><button class="btn sm primary" data-a="craving">Ride it out (timer)</button>${s && !s.mine ? `<button class="btn sm" data-a="addplan" data-trig="${esc(s.trigger)}">Save as my plan</button>` : ''}</div></div>`;
}

function phaseLabel(ph) {
  if (ph === 'quit') return 'Quit phase';
  if (ph === 'taper') { const d = diffDays(todayKey(), S.plan.quitDate); return `Taper · quit in ${d}d`; }
  return S.plan ? 'Baseline · plan ready' : 'Baseline';
}

// Today's rate since waking, projected to bedtime. Needs at least an hour awake and one pouch.
function paceInfo(m) {
  if (!m.logs.length) return null;
  const awakeH = (m.now - m.wake) / 3600e3;
  const leftH = Math.max(0, (m.sleep - m.now) / 3600e3);
  if (awakeH < 1) return null;
  const rate = m.logs.length / awakeH;
  const mgPer = m.used / m.logs.length;
  const projN = Math.round(m.logs.length + rate * leftH);
  return { perHour: round1(rate), projN, projMg: Math.round(projN * mgPer) };
}

function logRow(l) {
  return `<li data-a="editlog" data-id="${l.id}"><span class="t">${fmtLogTime(l)}</span><span class="grow"><b>${l.mg} mg</b>${trigsOf(l).length ? ` <span class="muted small">· ${esc(trigsOf(l).join(', '))}</span>` : ''}</span>${l.est ? '<span class="tag">est.</span>' : ''}${l.lapse ? '<span class="tag common">slip</span>' : ''}${l.early ? `<span class="tag">${l.early}m early</span>` : ''}<span class="faint">›</span></li>`;
}

function withdrawalCard(q) {
  const lapseStart = q.lastAfter ? Math.floor((Date.now() - q.lastAfter) / DAY) : q.daysSinceQuit;
  const d = lapseStart;
  let txt;
  if (d <= 2) txt = 'Days 1–3: withdrawal usually ramps up. Irritability, restlessness, poor focus, cravings, and sleep changes are expected. They mean it\'s working, not that something is wrong.';
  else if (d <= 7) txt = 'First week: symptoms tend to peak around now. A bad day here is normal and doesn\'t predict failure.';
  else if (d <= 28) txt = 'Weeks 2–4: for most people symptoms fade over this stretch. Cravings get shorter and further apart.';
  else txt = 'Past a month: occasional cravings can still pop up for months, usually tied to cues (coffee, driving, drinks). They\'re habits, not need.';
  return `<div class="card tight mt"><div class="small muted">Withdrawal: what's normal now</div><p class="small">${txt}</p>
    <p class="tiny faint">Timeline from smoking/smokeless research; pouch-specific data doesn't exist yet. If your mood drops hard, talk to your doctor. In crisis, call or text 988.</p></div>`;
}

function moneySaved() {
  const ppp = pricePerPouch();
  const p = S.plan;
  if (!ppp || !p || todayKey() < p.start) return null;
  const days = diffDays(p.start, todayKey()) + 1;
  const expected = (p.pouchesPerDay || 0) * days;
  const actual = S.logs.filter((l) => l.t >= dayStartMs(p.start)).length;
  return Math.max(0, (expected - actual) * ppp);
}

// ----- History -----
function viewHistory() {
  const m = logsByDay();
  const keys = new Set([...m.keys(), ...Object.keys(S.days)]);
  const t = todayKey();
  const sorted = [...keys].filter((k) => k <= t).sort().reverse();
  const shown = sorted.slice(0, historyLimit);
  return `<h1>History</h1>
    <button class="btn block" data-a="logmore">＋ Add a past pouch</button>
    ${shown.length ? '' : '<p class="muted mt2 center">Nothing logged yet.</p>'}
    ${shown.map((k) => {
      const ls = m.get(k) || [];
      const info = dayInfo(k);
      const mg = sum(ls.map((l) => l.mg));
      const b = budgetFor(k);
      return `<div class="card tight">
        <div class="day-head"><span class="grow">${esc(labelDay(k))}</span>
          <button class="chip small" data-a="editday" data-k="${k}">${DAY_TYPES[info.type].ico}${info.tags.map((t) => DAY_TAGS[t].ico).join('')} ${DAY_TYPES[info.type].label}</button></div>
        <div class="small muted num mt">${ls.length} pouch${ls.length === 1 ? '' : 'es'} · ${round1(mg)} mg${b != null ? ` / ${b} mg budget ${mg > b ? '<span class="tag common">over</span>' : '<span class="tag proven">on plan</span>'}` : ''}</div>
        ${ls.length ? `<ul class="list">${ls.map(logRow).join('')}</ul>` : ''}
      </div>`;
    }).join('')}
    ${sorted.length > historyLimit ? '<button class="btn block ghost" data-a="more-history">Show more</button>' : ''}`;
}

// ----- Insights -----
function dailySeries(n) {
  const m = logsByDay();
  const t = todayKey();
  const first = firstLogKey() || t;
  const out = [];
  for (let i = n - 1; i >= 0; i--) {
    const k = addDays(t, -i);
    if (k < first) continue;
    const ls = m.get(k) || [];
    const di = dayInfo(k);
    out.push({ k, mg: sum(ls.map((l) => l.mg)), n: ls.length, budget: budgetFor(k), type: di.type, tags: di.tags });
  }
  return out;
}

function barChart(series) {
  const W = 340, H = 170, padL = 30, padB = 22, padT = 10;
  const max = Math.max(6, ...series.map((d) => Math.max(d.mg, d.budget || 0)));
  const nice = Math.ceil(max / 6) * 6;
  const iw = W - padL - 4, ih = H - padB - padT;
  const bw = iw / series.length;
  const y = (v) => padT + ih - (v / nice) * ih;
  const grid = [0, nice / 2, nice].map((v) => `<line x1="${padL}" x2="${W - 4}" y1="${y(v)}" y2="${y(v)}" stroke="#242c37" stroke-width="1"/><text x="${padL - 6}" y="${y(v) + 4}" text-anchor="end" font-size="10" fill="#8d98a6">${v}</text>`).join('');
  const bars = series.map((d, i) => {
    const x = padL + i * bw;
    const h = Math.max(0, ih - (y(d.mg) - padT));
    const w = Math.max(2, bw - 2);
    const r = Math.min(4, w / 2, h);
    const sel = chartSel === d.k;
    const path = h > 0 ? `<path d="M${x + 1},${padT + ih} v${-(h - r)} q0,${-r} ${r},${-r} h${w - 2 * r} q${r},0 ${r},${r} v${h - r} z" fill="${C_SERIES}" opacity="${chartSel && !sel ? 0.45 : 1}"/>` : '';
    return `${path}<rect x="${x}" y="${padT}" width="${bw}" height="${ih + padB}" fill="transparent" data-a="chartsel" data-k="${d.k}"/>`;
  }).join('');
  // plan line as steps
  let plan = '';
  const pts = [];
  series.forEach((d, i) => { if (d.budget != null) pts.push([padL + i * bw, padL + (i + 1) * bw, y(d.budget)]); });
  if (pts.length) plan = `<path d="${pts.map((p, i) => `${i ? 'L' : 'M'}${p[0]},${p[2]} L${p[1]},${p[2]}`).join(' ')}" fill="none" stroke="#e8edf2" stroke-width="2" stroke-dasharray="4 3" opacity="0.8"/>`;
  const lbl = (i) => { const d = series[i]; return `<text x="${padL + i * bw + bw / 2}" y="${H - 6}" text-anchor="middle" font-size="10" fill="#8d98a6">${shortDate(d.k)}</text>`; };
  const labels = series.length ? [0, Math.floor((series.length - 1) / 2), series.length - 1].filter((v, i, a) => a.indexOf(v) === i).map(lbl).join('') : '';
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Milligrams per day">${grid}${bars}${plan}${labels}</svg>`;
}

function hourChart(n) {
  const t = todayKey();
  const from = addDays(t, -(n - 1));
  const work = new Array(24).fill(0), off = new Array(24).fill(0);
  const dset = { work: new Set(), off: new Set() };
  for (let k = from; k <= t; k = addDays(k, 1)) { const ty = dayInfo(k).type === 'work' ? 'work' : 'off'; if (k >= (firstLogKey() || t)) dset[ty].add(k); }
  for (const l of S.logs) {
    const k = logKey(l);
    if (k < from || k > t) continue;
    const ty = dayInfo(k).type === 'work' ? 'work' : 'off';
    (ty === 'work' ? work : off)[logHour(l)] += 1;
  }
  const nw = Math.max(1, dset.work.size), no = Math.max(1, dset.off.size);
  const W = 340, H = 150, padL = 26, padB = 20, padT = 8;
  const order = [...Array(24).keys()].map((h) => (h + S.settings.rollover) % 24);
  const vals = order.map((h) => [work[h] / nw, off[h] / no]);
  const max = Math.max(0.5, ...vals.flat());
  const nice = Math.ceil(max * 2) / 2;
  const iw = W - padL - 4, ih = H - padB - padT;
  const gw = iw / 24;
  const y = (v) => padT + ih - (v / nice) * ih;
  const bw = Math.max(2, (gw - 3) / 2);
  const bars = vals.map(([a, b], i) => {
    const x = padL + i * gw + 1;
    const r = (v, xx, c) => { const h = ih - (y(v) - padT); return h > 0.5 ? `<rect x="${xx}" y="${y(v)}" width="${bw}" height="${h}" rx="${Math.min(2, bw / 2)}" fill="${c}"/>` : ''; };
    return r(a, x, C_WORK) + r(b, x + bw + 1, C_OFF);
  }).join('');
  const grid = [0, nice].map((v) => `<line x1="${padL}" x2="${W - 4}" y1="${y(v)}" y2="${y(v)}" stroke="#242c37"/><text x="${padL - 5}" y="${y(v) + 4}" text-anchor="end" font-size="10" fill="#8d98a6">${v}</text>`).join('');
  const hl = (h) => { const d = new Date(2000, 0, 1, h); return d.toLocaleTimeString([], { hour: 'numeric' }).replace(':00', '').replace(' ', '').toLowerCase(); };
  const labels = [0, 6, 12, 18].map((i) => `<text x="${padL + i * gw + gw / 2}" y="${H - 5}" text-anchor="middle" font-size="10" fill="#8d98a6">${hl(order[i])}</text>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Pouches per hour, workdays vs other days">${grid}${bars}${labels}</svg>
    <div class="legend"><span><i style="background:${C_WORK}"></i>Workdays (${dset.work.size}d)</span><span><i style="background:${C_OFF}"></i>Other days (${dset.off.size}d)</span><span>avg pouches per hour</span></div>`;
}

function barRows(entries, total, fmt = (v) => v) {
  return entries.map(([k, v]) => `<div class="bar-row"><span>${esc(k)}</span><div class="bar-track"><div class="bar-fill" style="width:${total ? (v / total) * 100 : 0}%"></div></div><span class="num small muted">${fmt(v)}</span></div>`).join('');
}

function viewInsights() {
  const n = insightRange;
  const series = dailySeries(n);
  if (!S.logs.length) return `<h1>Insights</h1><p class="muted">Log a few pouches and your patterns show up here.</p>`;
  const t = todayKey();
  const from = addDays(t, -(n - 1));
  const logs = S.logs.filter((l) => { const k = logKey(l); return k >= from && k <= t; });
  // Averages use completed days only, so a half-finished today doesn't drag them down.
  const done = series.length > 1 ? series.filter((d) => d.k !== t) : series;
  const days = Math.max(1, done.length);
  const mgDay = sum(done.map((d) => d.mg)) / days;
  const pDay = sum(done.map((d) => d.n)) / days;
  const trig = countTriggers(logs);
  const trigE = Object.entries(trig).sort((a, b) => b[1] - a[1]).slice(0, 6);
  const str = {};
  logs.forEach((l) => { str[l.mg + ' mg'] = (str[l.mg + ' mg'] || 0) + 1; });
  const strE = Object.entries(str).sort((a, b) => parseFloat(a[0]) - parseFloat(b[0]));
  const gaps = [];
  const m = logsByDay();
  for (const d of series) { const ls = m.get(d.k); if (ls && ls.length) { const g = (ls[0].t - wakeSleep(d.k).wake) / 60000; if (g > -120) gaps.push(g); } }
  const gap = median(gaps);
  const cr = S.cravings.filter((c) => dayKey(c.start) >= from);
  const passed = cr.filter((c) => c.outcome === 'passed');
  const crMed = median(passed.map((c) => (c.end - c.start) / 1000));
  const ppp = pricePerPouch();
  const sel = series.find((d) => d.k === chartSel);
  const early = logs.filter((l) => l.early).length;
  return `<h1>Insights</h1>
    <div class="seg">${[14, 30, 90].map((r) => `<button class="${n === r ? 'on' : ''}" data-a="range" data-r="${r}">${r} days</button>`).join('')}</div>
    <div class="stats mt">
      <div class="stat"><div class="v">${round1(mgDay)}</div><div class="l">mg / day</div></div>
      <div class="stat"><div class="v">${round1(pDay)}</div><div class="l">pouches / day</div></div>
      <div class="stat"><div class="v">${gap == null ? '-' : fmtDur(Math.max(0, gap) * 60000)}</div><div class="l">wake → first pouch</div></div>
    </div>
    <div class="card">
      <div class="row spread"><h2>mg per day</h2>${S.plan ? '<span class="small muted">- - plan</span>' : ''}</div>
      <p class="small muted num" style="min-height:1.4em">${sel ? `${esc(labelDay(sel.k))} · ${DAY_TYPES[sel.type].label}: <b>${round1(sel.mg)} mg</b> (${sel.n} pouch${sel.n === 1 ? '' : 'es'})${sel.budget != null ? ` · budget ${sel.budget} mg` : ''}` : 'Tap a bar for details.'}</p>
      ${barChart(series)}
      <details class="mt"><summary class="small muted">Show as table</summary>
        <ul class="list small">${[...series].reverse().map((d) => `<li><span class="grow">${esc(labelDay(d.k))} · ${DAY_TYPES[d.type].label}</span><span class="num">${round1(d.mg)} mg${d.budget != null ? ` / ${d.budget}` : ''}</span></li>`).join('')}</ul></details>
    </div>
    ${(() => {
      const bl = computeBaseline();
      if (bl.days < 2) return '';
      const kinds = Object.keys(DAY_TYPES).filter((ty) => bl.byType[ty] && bl.byType[ty].n);
      return `<div class="card"><h2>Your days</h2>
        <ul class="list small">${kinds.map((ty) => `<li><span class="grow">${DAY_TYPES[ty].ico} ${DAY_TYPES[ty].label}s</span><span class="num">${round1(bl.byType[ty].mg)} mg avg</span><span class="faint tiny" style="width:42px;text-align:right">${bl.byType[ty].n}d</span></li>`).join('')}</ul>
        ${tagEffects(bl)}</div>`;
    })()}
    <div class="card"><h2>When you reach for one</h2>${hourChart(n)}</div>
    <div class="card"><h2>Triggers</h2>${trigE.length ? barRows(trigE, logs.length) : '<p class="small muted">Tag pouches with a trigger after logging to see this.</p>'}
      ${trigE.length && !S.ifthen.some((p) => p.trigger === trigE[0][0]) ? `<div class="banner mt"><span class="ico">🧭</span><div class="body">Your top trigger is <b>${esc(trigE[0][0])}</b> and it has no if-then plan yet.<div class="act"><button class="btn sm primary" data-a="addplan" data-trig="${esc(trigE[0][0])}">Make one</button></div></div></div>` : ''}</div>
    <div class="card"><h2>Strength mix</h2>${barRows(strE, logs.length)}
      <p class="tiny faint mt">Swapping 6s for 3s is common advice, not proven. The goal is fewer pouches overall.</p></div>
    <div class="card"><h2>Cravings</h2>
      <div class="stats"><div class="stat"><div class="v">${cr.length}</div><div class="l">logged</div></div>
      <div class="stat"><div class="v">${passed.length}</div><div class="l">rode out</div></div>
      <div class="stat"><div class="v">${crMed == null ? '-' : fmtDur(crMed * 1000)}</div><div class="l">typical length</div></div></div>
      ${early ? `<p class="small muted mt">${early} pouch${early === 1 ? '' : 'es'} taken before the pacing time in this range.</p>` : ''}</div>
    ${ppp ? `<div class="card"><h2>Money</h2><div class="stats">
      <div class="stat"><div class="v">${money(logs.length * ppp)}</div><div class="l">spent (${n}d)</div></div>
      <div class="stat"><div class="v">${money(pDay * ppp * 365)}</div><div class="l">per year at this rate</div></div>
      <div class="stat"><div class="v">${moneySaved() != null ? money(moneySaved()) : '-'}</div><div class="l">saved since plan</div></div></div>
      <p class="tiny muted mt">${priceNote(S.settings.pricePerCan, S.settings.pouchesPerCan)} Change it in More → Settings.</p></div>` : '<p class="small muted center">Add your price per can in More → Settings to see money stats.</p>'}`;
}

// ----- Plan -----
function newDraft() {
  const t = todayKey();
  const b = computeBaseline(S.plan && S.plan.start < t ? S.plan.start : t);
  return { startOpt: 'tomorrow', method: 'stepdown', weeks: 2, quitDate: addDays(t, 15), manualMg: b.days >= 3 ? null : (S.settings.usual ? String(Math.round(S.settings.usual.n * S.settings.usual.mg)) : ''), baseline: b };
}
function draftPlan(d) {
  const t = todayKey();
  const start = d.startOpt === 'today' ? t : addDays(t, 1);
  let quitDate;
  if (d.method === 'stepdown') quitDate = addDays(start, d.weeks * 7);
  else quitDate = d.quitDate;
  const base = baseFromBaseline(d.baseline, parseFloat(d.manualMg) || null);
  const ppd = d.baseline.days >= 3 ? d.baseline.pouchesAll : (base.work / avgPouchMg());
  return { start, quitDate, method: d.method, base, tagMult: learnTagMult(d.baseline, base), pouchesPerDay: round1(ppd), created: Date.now() };
}

function viewPlan() {
  const p = S.plan;
  const t = todayKey();
  const b = computeBaseline(p && p.start < t ? p.start : t);
  let top = '';
  if (!p || draft) {
    top = draft ? planBuilder() : `
      <div class="card">
        <h2>Where you are</h2>
        <p>${b.days ? `<b>${b.days}</b> day${b.days === 1 ? '' : 's'} of baseline logged. Average <b>${round1(b.mgAll)} mg</b> / ${round1(b.pouchesAll)} pouches a day${b.days >= 4 ? `; a typical day runs <b>${Math.round(b.lo)}–${Math.round(b.hi)} mg</b>` : ''}.` : 'No baseline data yet. Log normally for a week first.'}${usualVsLogs(b)}${b.skipped ? ` <span class="small muted">(${b.skipped} unlogged day${b.skipped === 1 ? '' : 's'} left out.)</span>` : ''}</p>
        ${b.days ? `<div class="stats mt">${Object.keys(DAY_TYPES).map((ty) => { const x = b.byType[ty]; return `<div class="stat"><div class="v">${x && x.n ? round1(x.mg) : '-'}</div><div class="l">${DAY_TYPES[ty].label} mg (${x ? x.n : 0}d)${x && x.n >= 3 ? `<br>${Math.round(x.lo)}–${Math.round(x.hi)}` : ''}</div></div>`; }).join('')}</div>
        ${tagEffects(b)}
        <p class="tiny faint mt">Your use swings day to day, and that's normal. Each kind of day gets its own budget, your usual week (game night included) is built into the plan, and a weekly flex covers rough days.</p>` : ''}
        <p class="small muted mt">The research says: <b>the quit date is the thing that matters.</b> Cutting down first works about as well as stopping outright, <i>if</i> you actually reach quit day. Most people who fail at a gradual taper drift off before quit day. So the taper here is short and the date is the anchor.</p>
        <button class="btn primary block mt" data-a="build" ${b.days < 1 ? '' : ''}>${b.days >= 7 ? 'Build my plan' : `Build a plan anyway${b.days ? '' : ' (enter your usual amount)'}`}</button>
      </div>`;
  } else {
    const ph = phase(t);
    const dq = diffDays(t, p.quitDate);
    top = `<div class="card accent">
      <div class="row spread"><h2>${p.method === 'stepdown' ? 'Step-down taper' : p.method === 'date' ? 'Quit on a date' : 'Custom taper'}</h2><span class="small muted">${ph === 'quit' ? 'Quit phase' : ph === 'taper' ? 'In progress' : 'Starts ' + esc(labelDay(p.start))}</span></div>
      <div class="stats mt">
        <div class="stat"><div class="v">${ph === 'quit' ? '✓' : dq}</div><div class="l">${ph === 'quit' ? 'quit day reached' : 'days to quit'}</div></div>
        <div class="stat"><div class="v">${shortDate(p.quitDate)}</div><div class="l">quit day</div></div>
        <div class="stat"><div class="v">${ph === 'taper' ? budgetFor(t) : ph === 'quit' ? 0 : '-'}</div><div class="l">today's mg</div></div>
      </div>
      ${planPreview(p)}
      <p class="tiny faint">Starting point: workday ${p.base.work} mg · day off ${p.base.off} mg · travel ${p.base.travel ?? p.base.off} mg. Quit date moves used: ${S.meta.quitMoves || 0}/1.</p>
      ${tagEffects(b)}
      <div class="grid2 mt"><button class="btn" data-a="build">Rebuild</button><button class="btn danger" data-a="delplan">Delete plan</button></div>
    </div>`;
  }
  return `<h1>Plan</h1>${top}
    <div class="card">
      <div class="row spread"><h2>If-then plans</h2><button class="btn sm" data-a="addplan">＋ Add</button></div>
      <p class="small muted">"If [trigger], then I'll [action]." The best-supported mental trick in the research (about 1.7× the odds).</p>
      ${S.ifthen.length ? `<ul class="list">${S.ifthen.map((x) => `<li><span class="grow"><b>If ${esc(x.trigger)}</b> → ${esc(x.action)}</span><button class="btn sm ghost" data-a="delifthen" data-id="${x.id}" aria-label="Delete">✕</button></li>`).join('')}</ul>` : '<p class="small faint">None yet. Start with your most common trigger.</p>'}
    </div>
    <div class="card">
      <h2>Doctor's plan</h2>
      <p class="small muted">After your visit, jot down what you agreed: medication, start date, dose, follow-up. The app stores it; it never suggests doses.</p>
      <textarea id="notes" placeholder="e.g. Varenicline, start Jan 20, quit day Jan 27, follow-up Feb 10">${esc(S.notes)}</textarea>
      <button class="btn sm mt" data-a="savenotes">Save notes</button>
    </div>`;
}

function planPreview(p) {
  const days = diffDays(p.start, p.quitDate);
  if (p.method === 'date') return `<p class="small muted mt">Prep days until quit day: stay at or under your usual amount, build if-then plans, line up support. Then stop.</p>`;
  // Day by day from your usual week (a check-in can still change any given day).
  const rows = [];
  for (let i = 0; i < Math.min(days, 56); i++) {
    const k = addDays(p.start, i);
    const tp = templateFor(k);
    rows.push(`<li><span class="grow">${keyToDate(k).toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })} <span class="faint">${DAY_TYPES[tp.type].ico}${tp.tags.map((t) => DAY_TAGS[t].ico).join('')}</span></span><span style="width:64px" class="num">${budgetFor(k, p, 'template')} mg</span><span style="width:64px" class="num faint">+${firstDelayMin(k, p)}m</span></li>`);
  }
  return `<details class="mt" ${days <= 14 ? 'open' : ''}><summary class="small muted">Day-by-day budget (from your usual week)</summary><ul class="list small">
    <li class="muted"><span class="grow">Day</span><span style="width:64px">Budget</span><span style="width:64px">1st pouch</span></li>
    ${rows.join('')}
    <li><span class="grow"><b>${shortDate(p.quitDate)}</b></span><span style="width:128px"><b>Quit day: 0</b></span></li>
  </ul></details>`;
}
// Your estimate from setup next to what your logs actually show.
function usualVsLogs(b) {
  const u = S.settings.usual;
  if (!u) return '';
  const est = `~${u.n}${u.pm ? ` ± ${u.pm}` : ''} pouches (~${Math.round(u.n * u.mg)} mg)`;
  if (b.days < 3) return ` <span class="small muted">You estimated ${est} a day.</span>`;
  const diff = b.pouchesAll - u.n;
  const verdict = Math.abs(diff) <= Math.max(1, u.pm) ? 'right in your range' : diff > 0 ? `${round1(diff)} more a day than you thought` : `${round1(-diff)} fewer a day than you thought`;
  return ` <span class="small muted">You estimated ${est}; your logs say ${round1(b.pouchesAll)}: ${verdict}.</span>`;
}

// "What moves your use": how much each activity changed your days, from your own logs.
function tagEffects(b) {
  const learned = learnTagMult(b, baseFromBaseline(b));
  const rows = Object.keys(DAY_TAGS).filter((t) => b.byTag[t] && b.byTag[t].n >= 2)
    .map((t) => [t, learned[t], b.byTag[t].n]).sort((x, y) => y[1] - x[1]);
  if (!rows.length) return '<p class="tiny faint mt">Tag your days in the check-in (Drinking, Gaming, Stressful…) and the app learns how much each one moves your use.</p>';
  return `<h3>What moves your use</h3><ul class="list small">${rows.map(([t, m, n]) => `<li><span class="grow">${DAY_TAGS[t].ico} ${DAY_TAGS[t].label} days</span><span class="num">${m >= 1 ? '+' : ''}${Math.round((m - 1) * 100)}%</span><span class="faint tiny" style="width:42px;text-align:right">${n}d</span></li>`).join('')}</ul>`;
}

function planBuilder() {
  const d = draft;
  const p = draftPlan(d);
  const t = todayKey();
  const span = diffDays(p.start, p.quitDate);
  const goal = S.settings.goalDate;
  const warn = [];
  if (span < 1) warn.push('Quit day has to be after the start.');
  if (d.method !== 'stepdown' && span > 14) warn.push(`${span} days is longer than the tested 2 weeks. In the only smokeless trial, a 6-week reduction did worse than quitting on a date. Shorter is better.`);
  if (goal && p.quitDate > goal) warn.push('That quit date is after your goal date.');
  return `<div class="card accent">
    <h2>Build your plan</h2>
    ${d.baseline.days < 3 ? `<label class="field"><span>Only ${d.baseline.days} day${d.baseline.days === 1 ? '' : 's'} logged. About how many mg a day do you use now?</span><input type="number" inputmode="decimal" id="pb-mg" value="${esc(d.manualMg)}" placeholder="e.g. 36 (six 6mg pouches)"></label>` : `<p class="small muted">From ${d.baseline.days} days of your data: ~${round1(d.baseline.mgAll)} mg/day.</p>`}
    <h3>Method</h3>
    <div class="seg">
      <button data-a="pb" data-k="method" data-v="stepdown" class="${d.method === 'stepdown' ? 'on' : ''}">Step-down</button>
      <button data-a="pb" data-k="method" data-v="date" class="${d.method === 'date' ? 'on' : ''}">Quit on date</button>
      <button data-a="pb" data-k="method" data-v="custom" class="${d.method === 'custom' ? 'on' : ''}">Custom</button>
    </div>
    <p class="small muted mt">${d.method === 'stepdown' ? 'The trial-tested schedule: down to <b>half</b> by the end of week 1, a <b>quarter</b> by the end of week 2, then stop. Pacing spreads each day\'s budget across your waking hours, and your first pouch gets pushed later each week. <span class="tag proven">tested in smokers</span>'
      : d.method === 'date' ? 'Pick a date and stop completely. Until then, stay at or under your usual amount and prepare. This did best in head-to-head trials, including the smokeless one. <span class="tag proven">best evidence</span>'
      : 'Pick your own quit date; the budget falls in a straight line to a quarter, then stop. <span class="tag common">longer tapers: weaker evidence</span>'}</p>
    <h3>Start</h3>
    <div class="seg"><button data-a="pb" data-k="startOpt" data-v="today" class="${d.startOpt === 'today' ? 'on' : ''}">Today</button><button data-a="pb" data-k="startOpt" data-v="tomorrow" class="${d.startOpt === 'tomorrow' ? 'on' : ''}">Tomorrow</button></div>
    ${d.method === 'stepdown' ? `<h3>Length</h3><div class="seg"><button data-a="pb" data-k="weeks" data-v="1" class="${d.weeks === 1 ? 'on' : ''}">1 week</button><button data-a="pb" data-k="weeks" data-v="2" class="${d.weeks === 2 ? 'on' : ''}">2 weeks</button></div>`
      : `<label class="field"><span>Quit day</span><input type="date" id="pb-date" min="${addDays(t, 1)}" value="${d.quitDate}"></label>`}
    ${warn.map((w) => `<div class="banner warn"><span class="ico">⚠️</span><div class="body">${esc(w)}</div></div>`).join('')}
    <h3>Preview</h3>
    ${span >= 1 ? planPreview(p) : ''}
    <p class="tiny faint">Event days add ~30% and pay it back over the next week. Travel days use your day-off numbers until you have travel data.</p>
    <div class="grid2 mt"><button class="btn" data-a="pbcancel">Cancel</button><button class="btn primary" data-a="pbsave" ${span < 1 ? 'disabled' : ''}>Start plan</button></div>
  </div>`;
}

function ifThenSheet(trigger) {
  const el = openSheet(`<h2>New if-then plan</h2>
    <label class="field"><span>If…</span><select id="it-t">${[...TRIGGERS, 'Other'].map((t) => `<option ${t === trigger ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>
    <label class="field" id="it-other-wrap" hidden><span>Describe the situation</span><input type="text" id="it-other" placeholder="e.g. at my desk after 2pm"></label>
    <label class="field"><span>…then I will</span><input type="text" id="it-a" placeholder=""></label>
    <button class="btn primary block mt" data-x="save">Save plan</button>`);
  const sel = $('#it-t', el), act = $('#it-a', el);
  const upd = () => { act.placeholder = ACTION_IDEAS[sel.value] || 'do something specific instead'; $('#it-other-wrap', el).hidden = sel.value !== 'Other'; };
  sel.onchange = upd; upd();
  $('[data-x=save]', el).onclick = () => {
    const trig = sel.value === 'Other' ? ($('#it-other', el).value.trim() || 'Other') : sel.value;
    const a = act.value.trim() || act.placeholder;
    S.ifthen.push({ id: uid(), trigger: trig, action: a });
    save(); closeSheet();
  };
}

// ----- Usual-week editor (onboarding + settings) -----
let weekDraft = null;
const weekSummary = (w) => `${DAY_TYPES[w.kind].ico} ${fmtHM(w.wake)}–${fmtHM(w.sleep)}${w.tags.length ? ' · ' + w.tags.map((t) => DAY_TAGS[t].ico).join('') : ''}`;
function refreshWeekSummary(d) {
  const el = document.querySelector(`.wk [data-sum="${d}"]`);
  if (el) el.textContent = weekSummary(weekDraft[d]);
}
function weekEditor(keepDraft = false) {
  if (!keepDraft || !weekDraft) weekDraft = S.settings.week.map((w) => ({ ...w, tags: [...w.tags] }));
  return `<div class="wk">${WEEK_ORDER.map((d) => {
    const w = weekDraft[d];
    return `<details class="card tight" data-d="${d}" style="margin:8px 0">
      <summary class="row spread"><b>${DAY_NAMES[d]}</b><span class="small muted" data-sum="${d}">${weekSummary(w)}</span></summary>
      <div class="chips mt">${['work', 'off'].map((k) => `<button class="chip ${w.kind === k ? 'on' : ''}" data-a="wkkind" data-d="${d}" data-k="${k}">${DAY_TYPES[k].ico} ${DAY_TYPES[k].label}</button>`).join('')}</div>
      <div class="grid2 mt">
        <label class="field"><span>Usually up</span><input type="time" data-wk-d="${d}" data-wk-f="wake" value="${w.wake}"></label>
        <label class="field"><span>Usually in bed</span><input type="time" data-wk-d="${d}" data-wk-f="sleep" value="${w.sleep}"></label>
      </div>
      <div class="small muted">Usually on this day</div>
      <div class="chips mt">${Object.entries(DAY_TAGS).filter(([t]) => t !== 'sick').map(([t, x]) => `<button class="chip ${w.tags.includes(t) ? 'on' : ''}" data-a="wktag" data-d="${d}" data-t="${t}">${x.ico} ${x.label}</button>`).join('')}</div>
      ${d === 1 ? '<button class="btn sm mt" data-a="wkcopy" data-d="1">Copy Monday to Tue–Fri</button>' : ''}
    </details>`;
  }).join('')}</div>`;
}

// ----- More -----
function viewMore() {
  const s = S.settings;
  return `<h1>More</h1>
    <div class="card">
      <h2>Settings</h2>
      <label class="field"><span>Your why (shown during cravings)</span><input type="text" id="s-why" value="${esc(s.why)}" placeholder="e.g. Be done for good by her birthday"></label>
      <div class="grid2">
        <label class="field"><span>Goal date</span><input type="date" id="s-goal" value="${esc(s.goalDate)}"></label>
        <label class="field"><span>Goal label</span><input type="text" id="s-goall" value="${esc(s.goalLabel)}" placeholder="e.g. Her birthday"></label>
      </div>
      <div class="grid2">
        <label class="field"><span>Price per can ($)</span><input type="number" inputmode="decimal" step="0.01" id="s-price" value="${s.pricePerCan ?? ''}" placeholder="e.g. 6.49"></label>
        <label class="field"><span>Pouches per can</span><input type="number" inputmode="numeric" id="s-ppc" value="${s.pouchesPerCan}"></label>
      </div>
      <p class="tiny muted" id="price-note" data-p="s-price" data-c="s-ppc">${priceNote(s.pricePerCan, s.pouchesPerCan)}</p>
      <label class="field"><span>Strengths you use (mg, comma-separated; first two get big buttons)</span><input type="text" id="s-str" value="${esc(s.strengths.join(', '))}"></label>
      <div class="grid2">
        <label class="field"><span>Normal day: about how many</span><input type="number" inputmode="numeric" min="0" max="80" id="s-usual-n" value="${s.usual ? s.usual.n : ''}" placeholder="e.g. 10"></label>
        <label class="field"><span>Give or take</span><input type="number" inputmode="numeric" min="0" max="40" id="s-usual-pm" value="${s.usual ? s.usual.pm : ''}" placeholder="e.g. 3"></label>
      </div>
      <label class="field"><span>Away / traveling until (days without a check-in count as Travel, not workdays)</span><input type="date" id="s-away" value="${esc(s.awayUntil || '')}"></label>
      <h3>Your usual week</h3>
      ${weekEditor()}
      <label class="field"><span>A "day" rolls over at (pouches before this count toward the previous night)</span>
        <select id="s-roll">${[0, 1, 2, 3, 4, 5, 6].map((h) => `<option value="${h}" ${s.rollover === h ? 'selected' : ''}>${fmtHM(pad(h) + ':00')}</option>`).join('')}</select></label>
      <button class="btn primary block" data-a="savesettings">Save settings</button>
    </div>
    <div class="card">
      <h2>Your data</h2>
      <p class="small muted">Everything stays on this phone. Nothing is uploaded anywhere. Back up weekly to Files or iCloud Drive.</p>
      <div class="grid2"><button class="btn" data-a="backup">💾 Back up</button><button class="btn" data-a="restore">📂 Restore</button></div>
      <input type="file" id="restore-file" accept="application/json,.json" hidden>
      <p class="tiny faint mt">Last backup: ${S.meta.lastBackup ? new Date(S.meta.lastBackup).toLocaleString() : 'never'} · ${S.logs.length} entries</p>
    </div>
    <div class="card">
      <h2>For your doctor</h2>
      <p class="small muted">A one-page summary (daily use, strengths, time to first pouch, triggers, cravings, your plan) plus a CSV of every entry.</p>
      <div class="grid2"><button class="btn" data-a="docsummary">📋 Summary</button><button class="btn" data-a="doccsv">📄 CSV</button></div>
      <h3>Questions worth asking</h3>
      <ul class="small steps">
        <li>Is varenicline (Chantix) right for me? It has the best evidence for quitting smokeless nicotine.</li>
        <li>Would nicotine replacement (gum or lozenge) help around quit day, and how long would I use it?</li>
        <li>Should I start medication before my quit date, and when?</li>
        <li>Can you refer me to counseling or a quitline? Counseling has strong evidence for smokeless.</li>
        <li>What should I watch for with mood and sleep, and when should I call you?</li>
      </ul>
    </div>
    <div class="card">
      <h2>Real help (free)</h2>
      <ul class="list small">
        <li><span class="grow"><b>1-800-QUIT-NOW</b> · free coaching, covers smokeless</span><a class="btn sm" href="tel:18007848669">Call</a></li>
        <li><span class="grow"><b>EX Program</b> · text-message support incl. nicotine pouches</span><a class="btn sm" href="sms:88709&body=EXPROGRAM">Text</a></li>
        <li><span class="grow"><b>988</b> · Suicide & Crisis Lifeline, if mood gets dark</span><a class="btn sm" href="tel:988">Call</a></li>
      </ul>
      <p class="tiny faint mt">Apps on their own haven't been shown to raise quit rates. Coaching, text programs, and medication have. Use this app <i>with</i> them.</p>
    </div>
    <div class="card">
      <h2>What the evidence says</h2>
      <ul class="small steps">
        <li><b>Quit date first.</b> Gradual vs. abrupt quit about equally overall, but in the biggest trial and the only smokeless trial, abrupt with a fixed date won, mainly because gradual quitters never reached quit day.</li>
        <li><b>Short tapers.</b> The tested schedule is 50% by week 1, 75% by week 2. A 6-week taper did worse.</li>
        <li><b>Counseling and quitlines</b> raise smokeless quit rates (~1.8×). Text programs ~1.5×.</li>
        <li><b>If-then plans</b> help modestly (~1.7× odds).</li>
        <li><b>Withdrawal</b> peaks in the first week and fades over 2–4 weeks for most people.</li>
      </ul>
      <h3>Evidence gaps</h3>
      <ul class="small steps faint">
        <li>No published trials of quitting nicotine pouches specifically. All of this is borrowed from smoking, snus, and dip.</li>
        <li>Stepping down mg strength or shortening time-in-mouth: common advice, not proven.</li>
        <li>"Cravings last 3–5 minutes" is repeated everywhere but has no good source. The app measures yours instead.</li>
      </ul>
      <p class="tiny faint">This app is a personal tracker, not medical advice. Pouches are not a quit aid.</p>
    </div>
    <div class="card">
      <h2>Install on iPhone</h2>
      <ol class="small steps">
        <li>Open this page in <b>Safari</b>.</li>
        <li>Tap the <b>Share</b> button (square with arrow).</li>
        <li>Tap <b>Add to Home Screen</b> → <b>Add</b>.</li>
        <li>Open it once from the home screen while online. After that it works with no internet.</li>
      </ol>
      <p class="tiny faint">Status: ${isStandalone() ? '✅ running as an installed app' : 'running in the browser'} · storage ${navigator.storage && navigator.storage.persisted ? '<span id="persist">checking…</span>' : 'n/a'}</p>
    </div>
    <button class="btn block danger mt" data-a="reset">Erase all data</button>
    <p class="tiny faint center mt">Last Can · v1 · offline · no accounts · no tracking</p>`;
}

// ----- Onboarding -----
function viewOnboarding() {
  const s = S.settings;
  return `<div class="center mt2"><img src="icons/icon-192.png" alt="" width="72" height="72" style="border-radius:16px"></div>
    <h1 class="center">Last Can</h1>
    <p class="center muted">A private, offline tracker to taper off pouches and quit for good. Nothing leaves your phone.</p>
    <div class="card">
      <h2>How it works</h2>
      <ol class="small steps">
        <li><b>Baseline (1+ week):</b> log every pouch with one tap. No limits. The app learns your real pattern: workdays vs. days off, times, triggers.</li>
        <li><b>Plan:</b> pick a quit date. A short step-down spreads a shrinking mg budget across your waking hours.</li>
        <li><b>Quit:</b> count pouch-free days. A slip never erases them.</li>
      </ol>
      <p class="small muted">Each morning, a 10-second check-in (kind of day, how late you'll be up) sets that day's budget and pacing.</p>
    </div>
    <div class="card">
      <h2>A few basics</h2>
      <p class="small muted">All optional. You can change these anytime in More.</p>
      <label class="field"><span>Price per can ($), for money stats</span><input type="number" inputmode="decimal" step="0.01" id="o-price" placeholder="e.g. 6.49"></label>
      <label class="field"><span>Pouches per can</span><input type="number" inputmode="numeric" id="o-ppc" value="${s.pouchesPerCan}"></label>
      <p class="tiny muted" id="price-note" data-p="o-price" data-c="o-ppc">${priceNote(null, s.pouchesPerCan)}</p>
      <h3>On a normal day</h3>
      <p class="small muted">Your best guess. Your logs will show the real number, and the app compares the two.</p>
      <div class="grid2">
        <label class="field"><span>About how many</span><input type="number" inputmode="numeric" min="0" max="80" id="o-usual-n" placeholder="e.g. 10"></label>
        <label class="field"><span>Give or take</span><input type="number" inputmode="numeric" min="0" max="40" id="o-usual-pm" placeholder="e.g. 3"></label>
      </div>
      <label class="field"><span>Mostly</span><select id="o-today-mg">${[...new Set(s.strengths)].sort((a, b) => b - a).map((x) => `<option value="${x}">${x} mg</option>`).join('')}</select></label>
      <h3>So far today</h3>
      <p class="small muted">How many have you had since you woke up? A rough count is fine. It becomes day one of your baseline and gives you a live pace.</p>
      <label class="field"><span>Pouches today</span><input type="number" inputmode="numeric" min="0" max="60" id="o-today-n" placeholder="e.g. 4"></label>
      <h3>Your usual week</h3>
      <p class="small muted">Rough is fine. Tap a day to set when you're usually up, when you go to bed, and what's usually on. Every morning you can still say "today's different."</p>
      ${weekEditor()}
      <div class="grid2">
        <label class="field"><span>Goal: done by</span><input type="date" id="o-goal"></label>
        <label class="field"><span>Goal label</span><input type="text" id="o-goall" placeholder="e.g. Her birthday"></label>
      </div>
      <label class="field"><span>Your why (shown when cravings hit)</span><input type="text" id="o-why" placeholder="Why are you doing this?"></label>
      <button class="btn primary block mt" data-a="onboard">Start baseline</button>
    </div>`;
}

// ---------- render ----------
function renderTabs() {
  const nav = $('#tabs');
  if (!S.settings.onboarded) { nav.hidden = true; return; }
  nav.hidden = false;
  const items = [['today', '◎', 'Today'], ['history', '☰', 'History'], ['insights', '📈', 'Insights'], ['plan', '🗺️', 'Plan'], ['more', '⋯', 'More']];
  nav.innerHTML = items.map(([id, i, l]) => `<button class="${tab === id ? 'on' : ''}" data-a="go" data-tab="${id}"><span class="i">${i}</span>${l}</button>`).join('');
}
function render() {
  try { renderInner(); }
  catch (e) {
    // Last-ditch screen: never leave a blank app with the user's data stuck inside.
    console.error(e);
    $('#tabs').hidden = true;
    app.innerHTML = `<h1>Something broke</h1><p class="muted">Your data is still on this phone. Save a copy first, then try again.</p>
      <p class="tiny faint">${esc(e && e.message)}</p>
      <button class="btn block primary mt" data-a="rawcopy">Copy my data</button>
      <button class="btn block mt" data-a="reload">Try again</button>`;
  }
}
function renderInner() {
  if (!S.settings.onboarded) app.innerHTML = viewOnboarding();
  else if (tab === 'today') app.innerHTML = viewToday();
  else if (tab === 'history') app.innerHTML = viewHistory();
  else if (tab === 'insights') app.innerHTML = viewInsights();
  else if (tab === 'plan') app.innerHTML = viewPlan();
  else app.innerHTML = viewMore();
  renderTabs();
  if (tab === 'more' && S.settings.onboarded && navigator.storage && navigator.storage.persisted) {
    navigator.storage.persisted().then((p) => { const el = $('#persist'); if (el) el.textContent = p ? 'persistent ✅' : 'not yet persistent (installing helps)'; });
  }
}

// ---------- actions ----------
const val = (id) => { const el = document.getElementById(id); return el ? el.value : ''; };
function parseStrengths(s) {
  const a = String(s).split(/[,\s]+/).map(parseFloat).filter((x) => x > 0 && x <= 50);
  return a.length ? [...new Set(a)] : [3, 6];
}

async function shareOrDownload(name, text, type) {
  const file = new File([text], name, { type });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return true; }
    catch (e) { if (e && e.name === 'AbortError') return false; }
  }
  // In an installed iPhone app a download link can strand you on a blank page.
  // Show the text to copy instead and don't claim it was saved.
  if (isIOS() || isStandalone()) {
    textSheet(name, text, 'Sharing isn\'t available here. Copy this and paste it into Notes or a file in Files.');
    return false;
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
  return true;
}

function doctorSummary() {
  const t = todayKey();
  const first = firstLogKey();
  const lines = [];
  lines.push('LAST CAN · nicotine pouch use summary');
  lines.push(`Generated ${new Date().toLocaleDateString()}`);
  if (!first) { lines.push('No entries logged yet.'); return lines.join('\n'); }
  const span = diffDays(first, t) + 1;
  lines.push(`Tracking since ${shortDate(first)} (${span} days, ${S.logs.length} pouches logged)`);
  const b = computeBaseline(S.plan ? S.plan.start : addDays(t, 1));
  lines.push('');
  const u = S.settings.usual;
  if (u) lines.push(`Self-reported usual: ~${u.n}${u.pm ? ` ± ${u.pm}` : ''} pouches/day, mostly ${u.mg} mg`);
  lines.push('BASELINE (before any taper)');
  lines.push(`  Average: ${round1(b.mgAll)} mg/day, ${round1(b.pouchesAll)} pouches/day over ${b.days} days`);
  for (const ty of Object.keys(DAY_TYPES)) if (b.byType[ty] && b.byType[ty].n) lines.push(`  ${DAY_TYPES[ty].label}: ${round1(b.byType[ty].mg)} mg/day (${b.byType[ty].n} days)`);
  if (b.firstGapMin != null) lines.push(`  Time from waking to first pouch (median): ${b.firstGapMin} min`);
  const str = {};
  S.logs.forEach((l) => { str[l.mg] = (str[l.mg] || 0) + 1; });
  lines.push(`  Strengths: ${Object.entries(str).sort((a, b2) => a[0] - b2[0]).map(([k, v]) => `${k} mg ×${v}`).join(', ')}`);
  const tr = {};
  Object.assign(tr, countTriggers(S.logs));
  const te = Object.entries(tr).sort((a, b2) => b2[1] - a[1]).slice(0, 5);
  if (te.length) lines.push(`  Top triggers: ${te.map(([k, v]) => `${k} (${v})`).join(', ')}`);
  for (const tg in b.byTag) if (b.byTag[tg].n >= 2) lines.push(`  ${DAY_TAGS[tg].label} days: ${round1(b.byTag[tg].mg)} mg/day (${b.byTag[tg].n} days)`);
  const last7 = dailySeries(7);
  lines.push('');
  lines.push(`LAST 7 DAYS: ${round1(avg(last7.map((d) => d.mg)))} mg/day avg`);
  last7.forEach((d) => lines.push(`  ${shortDate(d.k)} ${DAY_TYPES[d.type].label}${d.tags.length ? ' (' + d.tags.map((t) => DAY_TAGS[t].label).join(', ') + ')' : ''}: ${round1(d.mg)} mg, ${d.n} pouches${d.budget != null ? ` (budget ${d.budget})` : ''}`));
  const cr = S.cravings;
  if (cr.length) {
    const passed = cr.filter((c) => c.outcome === 'passed');
    const md = median(passed.map((c) => (c.end - c.start) / 1000));
    lines.push('');
    lines.push(`CRAVINGS: ${cr.length} logged, ${passed.length} ridden out${md ? `, median length ${fmtSec(md)}` : ''}`);
  }
  if (S.plan) {
    lines.push('');
    lines.push(`PLAN: ${S.plan.method === 'stepdown' ? 'step-down taper' : S.plan.method === 'date' ? 'quit on a date' : 'custom taper'}, start ${shortDate(S.plan.start)}, quit day ${shortDate(S.plan.quitDate)}`);
    if (phase() === 'quit') { const q = quitStats(); lines.push(`  Pouch-free days: ${q.total} total, current run ${q.run}, slips since quit day: ${q.lapses}`); }
  }
  if (S.notes) { lines.push(''); lines.push('NOTES: ' + S.notes); }
  return lines.join('\n');
}

function doctorCSV() {
  const rows = [['date', 'time', 'day', 'day_type', 'mg', 'trigger', 'early_min', 'slip']];
  [...S.logs].sort((a, b) => a.t - b.t).forEach((l) => {
    const d = wall(l.t, l.o);
    const k = logKey(l);
    rows.push([`${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`, `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`, k, dayInfo(k).type, l.mg, trigsOf(l).join('; '), l.early || '', l.lapse ? 'yes' : '']);
  });
  return rows.map((r) => r.map((c) => /[",\n]/.test(String(c)) ? `"${String(c).replace(/"/g, '""')}"` : c).join(',')).join('\n');
}

const actions = {
  go(el) { tab = el.dataset.tab; draft = tab === 'plan' ? draft : null; chartSel = null; render(); window.scrollTo(0, 0); },
  log(el) { logPouch(Number(el.dataset.mg)); },
  logmore() { customLogSheet(); },
  reload() { location.reload(); },
  rawcopy() { textSheet('Your raw data', localStorage.getItem(KEY) || '', 'Save this text somewhere safe (Notes, Files). It can be restored later.'); },
  addpast(el) { const t = keyToDate(el.dataset.k); t.setHours(12, 0, 0, 0); customLogSheet(t.getTime()); },
  markfree(el) { const k = el.dataset.k; const i = dayInfo(k); S.days[k] = { type: i.type, wake: i.wake, sleep: i.sleep, tags: i.tags, checked: true }; save(); render(); toast('Marked pouch-free. Nice.'); },
  craving() { cravingSheet(); },
  checkin() { checkinSheet(); },
  editday(el) { checkinSheet(el.dataset.k); },
  editlog(el) { editLogSheet(el.dataset.id); },
  dismiss(el) { S.meta.dismissed[el.dataset.id] = todayKey(); save(); render(); },
  readiness() { const r = readinessDue(); if (r) readinessSheet(r); },
  'apply-update'() { if (waitingSW && waitingSW.waiting) { applyingUpdate = true; waitingSW.waiting.postMessage('skipWaiting'); } else location.reload(); },
  'more-history'() { historyLimit += 30; render(); },
  range(el) { insightRange = Number(el.dataset.r); chartSel = null; render(); },
  chartsel(el) { chartSel = chartSel === el.dataset.k ? null : el.dataset.k; render(); },
  build() { draft = newDraft(); tab = 'plan'; render(); },
  pb(el) {
    const k = el.dataset.k; let v = el.dataset.v;
    if (k === 'weeks') v = Number(v);
    captureDraftInputs();
    draft[k] = v;
    render();
  },
  pbcancel() { draft = null; render(); },
  pbsave() {
    captureDraftInputs();
    const p = draftPlan(draft);
    if (diffDays(p.start, p.quitDate) < 1) { toast('Quit day has to be after the start'); return; }
    if (draft.baseline.days < 3 && !(parseFloat(draft.manualMg) > 0)) { toast('Enter about how many mg a day you use'); return; }
    S.plan = p;
    S.meta.quitMoves = 0;
    draft = null;
    save(); render();
    toast(`Plan set. Quit day: ${labelDay(p.quitDate)}`);
  },
  delplan() { confirmSheet('Delete plan?', 'Your logs stay. You\'ll be back in baseline mode with no budget.', 'Delete plan', () => { S.plan = null; save(); }); },
  addplan(el) { ifThenSheet(el.dataset.trig); },
  delifthen(el) { S.ifthen = S.ifthen.filter((x) => x.id !== el.dataset.id); save(); render(); },
  savenotes() { S.notes = val('notes'); save(); toast('Notes saved'); },
  wktag(el) {
    const w = weekDraft[Number(el.dataset.d)], t = el.dataset.t;
    w.tags = w.tags.includes(t) ? w.tags.filter((x) => x !== t) : [...w.tags, t];
    el.classList.toggle('on', w.tags.includes(t));
    refreshWeekSummary(Number(el.dataset.d));
  },
  wkkind(el) {
    const d = Number(el.dataset.d);
    weekDraft[d].kind = el.dataset.k;
    document.querySelectorAll(`[data-a=wkkind][data-d="${d}"]`).forEach((x) => x.classList.toggle('on', x.dataset.k === el.dataset.k));
    refreshWeekSummary(d);
  },
  wkcopy(el) {
    const from = Number(el.dataset.d);
    for (const d of [1, 2, 3, 4, 5]) if (d !== from) weekDraft[d] = { ...weekDraft[from], tags: [...weekDraft[from].tags] };
    const open = [...document.querySelectorAll('.wk details[open]')].map((x) => x.dataset.d);
    const host = el.closest('.wk');
    host.outerHTML = weekEditor(true);
    open.forEach((d) => { const x = document.querySelector(`.wk details[data-d="${d}"]`); if (x) x.open = true; });
    toast(`Copied ${DAY_NAMES[from]} to the other weekdays`);
  },
  savesettings() {
    const s = S.settings;
    s.why = val('s-why').trim();
    s.goalDate = val('s-goal');
    s.goalLabel = val('s-goall').trim();
    const price = parseFloat(val('s-price'));
    s.pricePerCan = fixPrice(price);
    const ppc = parseInt(val('s-ppc'), 10);
    s.pouchesPerCan = ppc > 0 ? ppc : 15;
    s.strengths = parseStrengths(val('s-str'));
    const un = parseFloat(val('s-usual-n'));
    s.usual = un > 0 ? { n: un, pm: Math.max(0, parseFloat(val('s-usual-pm')) || 0), mg: (s.usual && s.usual.mg) || Math.max(...s.strengths) } : null;
    if (weekDraft) s.week = weekDraft.map((w) => ({ ...w, tags: [...w.tags] }));
    s.rollover = Number(val('s-roll'));
    const away = val('s-away');
    if (away !== (s.awayUntil || '')) {
      // Extending a trip keeps its start; a new trip (old one over or none) starts today.
      const ongoing = s.awayUntil && s.awayFrom && s.awayUntil >= todayKey();
      s.awayUntil = away;
      s.awayFrom = away ? (ongoing ? s.awayFrom : todayKey()) : '';
    }
    save(); render(); toast('Settings saved');
  },
  async backup() {
    const name = `last-can-backup-${todayKey()}.json`;
    const ok = await shareOrDownload(name, JSON.stringify(S, null, 1), 'application/json');
    if (ok) { S.meta.lastBackup = Date.now(); save(); render(); toast('Backup saved'); }
  },
  restore() {
    const inp = document.getElementById('restore-file');
    inp.onchange = () => {
      const f = inp.files && inp.files[0];
      if (!f) return;
      f.text().then((txt) => {
        let data;
        try { data = JSON.parse(txt); } catch (e) { toast('That file isn\'t a Last Can backup'); return; }
        if (!data || !Array.isArray(data.logs) || !data.settings) { toast('That file isn\'t a Last Can backup'); return; }
        const clean = sanitize(data);
        confirmSheet('Restore backup?', `This replaces everything on this phone with the backup (${clean.logs.length} entries). Your current data is kept as an undo until the next restore or erase.`, 'Restore', () => {
          snapshot();
          S = clean; save();
          toast('Backup restored', 'Undo', undoSnapshot, 8000);
        });
      });
      inp.value = '';
    };
    inp.click();
  },
  async docsummary() {
    const text = doctorSummary();
    const el = openSheet(`<h2>Doctor summary</h2><textarea style="min-height:300px;font-size:12px;font-family:ui-monospace,Menlo,monospace" readonly>${esc(text)}</textarea>
      <div class="grid2 mt"><button class="btn" data-x="copy">Copy</button><button class="btn primary" data-x="share">Share</button></div>`);
    $('[data-x=copy]', el).onclick = async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch (e) { toast('Select the text and copy it'); } };
    $('[data-x=share]', el).onclick = async () => {
      if (navigator.share) { try { await navigator.share({ title: 'Nicotine pouch summary', text }); } catch (e) { /* cancelled */ } }
      else shareOrDownload('pouch-summary.txt', text, 'text/plain');
    };
  },
  doccsv() { shareOrDownload(`pouch-log-${todayKey()}.csv`, doctorCSV(), 'text/csv'); },
  reset() {
    confirmSheet('Erase everything?', 'All logs, plans and settings on this phone will be deleted. Back up first if you might want them.', 'Erase all', () => {
      snapshot();
      localStorage.removeItem(KEY); S = load(); tab = 'today'; draft = null;
      toast('Erased', 'Undo', undoSnapshot, 8000);
    });
  },
  onboard() {
    const s = S.settings;
    const price = parseFloat(val('o-price'));
    s.pricePerCan = fixPrice(price);
    const ppc = parseInt(val('o-ppc'), 10);
    s.pouchesPerCan = ppc > 0 ? ppc : 15;
    if (weekDraft) s.week = weekDraft.map((w) => ({ ...w, tags: [...w.tags] }));
    s.goalDate = val('o-goal');
    s.goalLabel = val('o-goall').trim();
    s.why = val('o-why').trim();
    s.onboarded = true;
    S.meta.created = Date.now();
    S.meta.ciPrompted = todayKey(); // just set up; tomorrow's the first morning check-in
    // "So far today": spread the count evenly between this morning's usual wake time
    // and now, marked as estimates, so today counts as baseline day one.
    const un = parseFloat(val('o-usual-n'));
    if (un > 0) s.usual = { n: un, pm: Math.max(0, parseFloat(val('o-usual-pm')) || 0), mg: parseFloat(val('o-today-mg')) || Math.max(...s.strengths) };
    const n = clamp(parseInt(val('o-today-n'), 10) || 0, 0, 60);
    if (n > 0) {
      const mg = parseFloat(val('o-today-mg')) || Math.max(...s.strengths);
      const now = Date.now();
      let from = wakeSleep(todayKey()).wake;
      if (!(from < now - 10 * 60000)) from = now - n * 45 * 60000;
      for (let i = 0; i < n; i++) {
        const t = Math.round(from + ((i + 0.5) * (now - from)) / n);
        S.logs.push({ id: uid(), t, o: tzo(t), mg, est: true });
      }
    }
    save();
    tab = 'today';
    render();
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
};

function undoSnapshot() {
  const prev = localStorage.getItem(KEY + '.prev');
  if (!prev) return;
  localStorage.setItem(KEY, prev);
  S = load(); render(); toast('Previous data is back');
}
function textSheet(title, text, note) {
  const el = openSheet(`<h2>${esc(title)}</h2>${note ? `<p class="small muted">${esc(note)}</p>` : ''}
    <textarea style="min-height:260px;font-size:12px;font-family:ui-monospace,Menlo,monospace" readonly>${esc(text)}</textarea>
    <button class="btn primary block mt" data-x="copy">Copy</button>`);
  $('[data-x=copy]', el).onclick = async () => {
    try { await navigator.clipboard.writeText(text); toast('Copied'); }
    catch (e) { const ta = $('textarea', el); ta.focus(); ta.select(); toast('Selected. Tap Copy in the menu.'); }
  };
}

function captureDraftInputs() {
  if (!draft) return;
  const mg = document.getElementById('pb-mg');
  if (mg) draft.manualMg = mg.value;
  const dt = document.getElementById('pb-date');
  if (dt && dt.value) draft.quitDate = dt.value;
}

document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (!el) return;
  const fn = actions[el.dataset.a];
  if (fn) { e.preventDefault(); fn(el); }
});
document.addEventListener('input', (e) => {
  if (!/^(s|o)-(price|ppc)$/.test(e.target.id)) return;
  const note = document.getElementById('price-note');
  if (note) note.innerHTML = priceNote(val(note.dataset.p), val(note.dataset.c));
});
document.addEventListener('change', (e) => {
  if (e.target.id === 'pb-date') { captureDraftInputs(); render(); }
  if (e.target.dataset && e.target.dataset.wkD != null && weekDraft) {
    const d = Number(e.target.dataset.wkD);
    if (e.target.value) weekDraft[d][e.target.dataset.wkF] = e.target.value;
    refreshWeekSummary(d);
  }
  if (e.target.id === 'notes') { S.notes = e.target.value; save(); }
});

// ---------- live refresh ----------
setInterval(() => {
  if (sheetOpen || !S.settings.onboarded) return;
  const a = document.activeElement;
  if (a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)) return;
  if (tab === 'today') render();
}, 15000);
let lastDay = null;
const typing = () => { const a = document.activeElement; return !!(a && /INPUT|TEXTAREA|SELECT/.test(a.tagName)); };
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  if (swReg) swReg.update().catch(() => {});
  const newDay = todayKey() !== lastDay;
  if (newDay) { lastDay = todayKey(); if (!sheetOpen && !typing()) tab = 'today'; }
  // Never wipe something half-typed or an open sheet just because you switched apps.
  if (!sheetOpen && !typing() && (tab === 'today' || newDay)) render();
  autoCheckin();
});

// ---------- service worker ----------
let swReg = null;
let applyingUpdate = false;
if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then((reg) => {
    swReg = reg;
    reg.update().catch(() => {}); // check for a newer version on every launch
    if (reg.waiting && navigator.serviceWorker.controller) { waitingSW = reg; render(); }
    reg.addEventListener('updatefound', () => {
      const nw = reg.installing;
      if (!nw) return;
      nw.addEventListener('statechange', () => {
        if (nw.state === 'installed' && navigator.serviceWorker.controller) { waitingSW = reg; if (!sheetOpen && !typing()) render(); }
      });
    });
  }).catch((e) => console.warn('SW registration failed', e));
  // A new version took over. Reload right away if nothing would be lost (still onboarding,
  // or nothing open/half-typed); otherwise offer it in a banner.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) { hadController = true; return; } // first install, not an update
    if (applyingUpdate || !S || !S.settings.onboarded || (!sheetOpen && !typing())) {
      // Never reload twice in a row: a reload loop looks like a blank screen.
      let last = 0; try { last = +sessionStorage.getItem('lastcan.reloadAt') || 0; } catch (e) {}
      if (Date.now() - last > 15000) {
        try { sessionStorage.setItem('lastcan.reloadAt', String(Date.now())); } catch (e) {}
        location.reload(); return;
      }
    }
    waitingSW = swReg; render();
  });
}

// First time the app is opened each new day: open the morning check-in by itself.
// Once per day; dismissing it leaves the banner so it can be done later.
function autoCheckin() {
  if (!S.settings.onboarded || sheetOpen || typing()) return;
  const k = todayKey();
  if (dayInfo(k).checked || S.meta.ciPrompted === k) return;
  S.meta.ciPrompted = k;
  save();
  tab = 'today';
  render();
  checkinSheet(k);
}

S = load();
lastDay = todayKey();
render();
autoCheckin();
// Expose for debugging/testing in the browser console only.
window.__lastcan = { get state() { return S; }, todayModel, budgetFor, computeBaseline, phase, dayKey };
})();
