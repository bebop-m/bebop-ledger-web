/* 界面标记的唯一拼接方式。插进来的值一律转义，只有本函数的产物才按标记原样拼入。
   公司名、备注和文件名都来自账本或外部文件，不能当作可信标记。 */
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

class Markup {
  constructor(text) { this.text = text; }
  toString() { return this.text; }
}

function put(value) {
  if (value === null || value === undefined || typeof value === 'boolean') return '';
  if (value instanceof Markup) return value.text;
  if (Array.isArray(value)) return value.map(put).join('');
  return String(value).replace(/[&<>"']/g, (char) => ESCAPES[char]);
}

export const html = (parts, ...values) => new Markup(parts.reduce((text, part, index) => text + part + (index < values.length ? put(values[index]) : ''), ''));
/* 只用于仓库里写死的标记，例如图标路径 */
export const trusted = (text) => new Markup(text);
