/* 证券代码与填写的数字。按代码认出在哪里交易、用什么钱交易 */
import { normalizeSymbol } from '../utils.js';

const PLACES = [
  [/^8\d{4}\.HK$/, '港股', 'CNY'], [/^\d{5}\.HK$/, '港股', 'HKD'],
  [/^900\d{3}\.SH$/, '沪市 B 股', 'USD'], [/^200\d{3}\.SZ$/, '深市 B 股', 'HKD'],
  [/^\d{6}\.SH$/, '沪市', 'CNY'], [/^\d{6}\.SZ$/, '深市', 'CNY'], [/^[A-Z]{1,5}([.-][A-Z])?$/, '美股', 'USD']
];
const placeOf = (symbol) => PLACES.find(([pattern]) => pattern.test(symbol));
/* 全角数字和字母换成半角 */
const narrow = (value) => String(value ?? '').replace(/[！-～]/g, (char) => String.fromCharCode(char.charCodeAt(0) - 0xfee0)).replace(/　/g, ' ').trim();
/* 港股代码常省掉前面的 0，700 就是 00700 */
const SHORT = /^(\d{3,4})(\.HK)?$/i;
export const isShort = (value) => SHORT.test(narrow(value));
const coded = (value) => normalizeSymbol(narrow(value).replace(SHORT, (_, digits) => `${digits.padStart(5, '0')}.HK`));

/* 认得出的代码换成统一写法，认不出的给空 */
export function symbolOf(value) {
  const symbol = coded(value);
  return placeOf(symbol) || /^[A-Z][A-Z0-9.-]*$/.test(symbol) ? symbol : '';
}
export const currencyOf = (symbol) => placeOf(symbol)?.[2] || 'USD';
export const marketOf = (symbol) => placeOf(symbol)?.[1] || '其他市场';
/* 能不能当成一个完整的代码来用，搜索里“使用此代码”靠它判断 */
export const isCode = (value) => Boolean(placeOf(coded(value)));

/* 填写的数字。允许全角，也允许规规矩矩的千分位，不接受科学计数和多余的字。
   逗号或空格不在千分位上时（12,50）说不准是多少，不猜，给空 */
const PLAIN = /^-?(\d*\.?\d+|\d+\.)$/;
const GROUPED = /^-?[1-9]\d{0,2}([, ])\d{3}(\1\d{3})*(\.\d*)?$/;
export function numberOf(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const text = narrow(value).replace(/\s/g, ' ');
  return PLAIN.test(text) || GROUPED.test(text) ? Number(text.replace(/[, ]/g, '')) : null;
}
/* 去掉逗号和空格就是个数字，只是它们放得不对 */
export const isJumbled = (value) => numberOf(value) === null && PLAIN.test(narrow(value).replace(/[,\s]/g, ''));
