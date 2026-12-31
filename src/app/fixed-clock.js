/* 固定时钟：把「今天」挪到指定日期的本地正午。
   默认继续走时，因为界面里有按毫秒判断的误触保护，时间冻住会让点击失效；
   对照脚本需要逐字节可重复，传 frozen 停在这一刻。 */
export function createFixedDate(today, { frozen = false, RealDate = Date } = {}) {
  const [year, month, day] = String(today).split('-').map(Number);
  const target = new RealDate(year, month - 1, day, 12).getTime();
  const check = new RealDate(target);
  if (!Number.isFinite(target) || check.getMonth() !== month - 1 || check.getDate() !== day) throw new Error(`日期无效：${today}`);
  const offset = target - RealDate.now();
  const now = () => (frozen ? target : RealDate.now() + offset);
  return class FixedDate extends RealDate {
    constructor(...args) { super(...(args.length ? args : [now()])); }
    static now() { return now(); }
  };
}

export function installFixedClock(today, options = {}) {
  const RealDate = globalThis.Date;
  globalThis.Date = createFixedDate(today, { ...options, RealDate });
  return () => { globalThis.Date = RealDate; };
}
