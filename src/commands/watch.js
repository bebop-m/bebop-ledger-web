/* 观察与复盘的开关和“看过没有”（J5）。只记在这台设备的偏好里，不进账本，不进备份，也不同步。
   五个开关和 AI 解释都从关着开始，各管各的。没开的那一类连算都不算。
   看过、标了有用或忽略的，同一件事不再出现；解除以后清掉，再发生就是新的一件。有用和忽略都不改投资模型。 */
import { SWITCHES, familyOf, observe } from '../selectors/observe.js';
import { addDays } from '../selectors/market-days.js';

export const LATER_DAYS = 7;
export const QUIET_DAYS = 30;
const SETTINGS = 'observe';
const record = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});

export function createWatch({ prefs = null, bookOf = () => '', explainer = null } = {}) {
  const spare = new Map(); const views = new WeakMap(); const store = prefs || spare;
  const settings = () => { const { on, quiet, ai } = record(store.get(SETTINGS)); return { on: SWITCHES.filter((name) => Array.isArray(on) && on.includes(name)), quiet: typeof quiet === 'string' ? quiet : '', ai: ai === true }; };
  const place = () => `${SETTINGS}:${bookOf()}`;
  const notes = () => { const { seen, until, muted, said } = record(store.get(place())); return { seen: { ...record(seen) }, until: { ...record(until) }, muted: Array.isArray(muted) ? [...muted] : [], said: { ...record(said) } }; };
  const keepSettings = (change) => { void store.set(SETTINGS, { ...settings(), ...change }); };
  const keep = (value) => { void store.set(place(), value); };

  /* 同一份视图、同样的开关，只算一次 */
  function look(view, reports = null) {
    const { on } = settings(); const key = on.join();
    if (!on.length) return { events: [], checked: new Set(), unsure: false, on: '' };
    const kept = views.get(view);
    if (kept?.key === key && kept.reports === reports) return kept.found;
    const found = observe(view, { on, reports }); views.set(view, { key, reports, found }); return found;
  }
  /* 关掉的公司不列。几张合约合在一起的，只去掉那家的 */
  function shown(events, muted) {
    return events.map((item) => { const parts = item.parts.filter((part) => !muted.includes(part.symbol)); return parts.length === item.parts.length ? item : { ...item, parts, ...(item.near ? { near: item.near.filter((one) => !muted.includes(one.symbol)) } : {}) }; }).filter((item) => item.parts.length);
  }
  const allows = () => Boolean(explainer) && settings().ai;

  return {
    explains: Boolean(explainer), sample: explainer?.sample === true,
    get settings() { return settings(); },
    get muted() { return notes().muted; },
    isQuiet: (today) => settings().quiet > today,
    /* 现在有哪些事，card 是总览上该出现的那一件 */
    read(view, reports) {
      const { events, unsure, on } = look(view, reports); const { seen, until, muted } = notes(); const list = shown(events, muted);
      const isNew = (item) => item.parts.some(({ key }) => !seen[key] && !(until[key] > view.today));
      return { events: list, unsure, on, card: settings().quiet > view.today ? null : list.find(isNew) || null };
    },
    find(view, reports, id) { return this.read(view, reports).events.find((item) => item.id === id) || null; },
    voteOf: (event) => { const { seen } = notes(); return event.parts.map(({ key }) => seen[key]).find((value) => value === 'useful' || value === 'ignored') || ''; },
    /* 数据更新以后，把已经解除的清掉。这次查不清的留着，不当成已经恢复 */
    settle(view, reports) {
      const { events, checked } = look(view, reports); if (!checked.size) return;
      const live = new Set(events.flatMap((item) => item.parts.map(({ key }) => key))); const own = notes();
      const gone = [...new Set([...Object.keys(own.seen), ...Object.keys(own.until)])].filter((key) => checked.has(familyOf(key)) && !live.has(key));
      if (!gone.length) return;
      gone.forEach((key) => { delete own.seen[key]; delete own.until[key]; }); keep(own);
    },
    /* 说好过几天再提的，中途点开看也还是到时候再提 */
    see(event, today) {
      const own = notes(); const fresh = event.parts.filter(({ key }) => !own.seen[key] && !(own.until[key] > today)); if (!fresh.length) return;
      fresh.forEach(({ key }) => { own.seen[key] = 'seen'; delete own.until[key]; }); keep(own);
    },
    vote(event, value) { const own = notes(); event.parts.forEach(({ key }) => { own.seen[key] = value; delete own.until[key]; }); keep(own); },
    later(event, today) { const own = notes(); event.parts.forEach(({ key }) => { delete own.seen[key]; own.until[key] = addDays(today, LATER_DAYS); }); keep(own); },
    mute(symbol, yes = true) { const own = notes(); own.muted = own.muted.filter((item) => item !== symbol); if (yes) own.muted.push(symbol); keep(own); },
    toggle(name) { const { on } = settings(); if (SWITCHES.includes(name)) keepSettings({ on: SWITCHES.filter((item) => (item === name) !== on.includes(item)) }); },
    quiet(today) { keepSettings({ quiet: settings().quiet > today ? '' : addDays(today, QUIET_DAYS) }); },
    /* 收回授权：正在问的作废，问过的也删掉 */
    toggleExplain() {
      if (!explainer) return;
      const ai = !settings().ai; keepSettings({ ai });
      if (!ai) { explainer.stop(); const own = notes(); if (Object.keys(own.said).length) { own.said = {}; keep(own); } }
    },
    /* 已经有的解释。内容没变就用这一份，不再问 */
    said: (event) => { if (!allows()) return ''; const text = notes().said[explainer.keyOf(event)]; return typeof text === 'string' ? text : ''; },
    async explain(event) {
      if (!allows()) return '';
      const key = explainer.keyOf(event); const kept = this.said(event); if (!key || kept) return kept;
      const book = place(); const text = await explainer.ask(event);
      // 等的时候关掉了，或者换了账本，就不要了
      if (!text || !allows() || place() !== book) return '';
      const own = notes(); own.said = Object.fromEntries([...Object.entries(own.said).filter(([name]) => name !== key), [key, text]].slice(-12)); keep(own); return text;
    }
  };
}
