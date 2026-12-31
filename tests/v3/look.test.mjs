import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createFormat, spoken } from '../../src/ui/format.js';
import { html } from '../../src/ui/html.js';
import { applyTheme, themeOf } from '../../src/ui/theme.js';

const css = (name) => readFile(new URL(`../../src/ui/${name}.css`, import.meta.url), 'utf8');
test('跟随系统的深色和手动选的深色是同一套色值', async () => {
  const text = await css('tokens'); const values = (from) => text.slice(text.indexOf(from)).match(/\{([^{}]*)\}/)[1].replace(/\s+/g, ' ').trim();
  assert.equal(values(':root:not([data-theme="light"])'), values(':root[data-theme="dark"]'));
});
test('字号都跟着系统的字体大小走，只有顶栏标题固定', async () => {
  const fixed = (await css('base')).split('\n').filter((line) => /font(-size)?:[^;]*\d(px|pt)/.test(line)).map((line) => line.split(' {')[0]);
  assert.deepEqual(fixed, ['.apphead h1', '.apphead.sub h1']);
});
test('标签栏的样式名不和图表的颜色重名', async () => {
  const text = await css('base'); assert.doesNotMatch(text, /(^|\n)\.(flat|fluid|snug|views)\s*\{/);
});
test('外观只认三种，不认识的按跟随系统', () => {
  assert.deepEqual(['light', 'dark', 'auto', null, 'toString'].map(themeOf), ['light', 'dark', 'auto', 'auto', 'auto']);
  const metas = [{ media: '(prefers-color-scheme: light)' }, { media: '(prefers-color-scheme: dark)' }]; const doc = { documentElement: { dataset: {} }, querySelectorAll: () => metas };
  applyTheme('dark', doc); assert.equal(doc.documentElement.dataset.theme, 'dark'); assert.deepEqual(metas.map((item) => item.content), ['#11151e', '#11151e']);
  applyTheme('auto', doc); assert.equal('theme' in doc.documentElement.dataset, false); assert.deepEqual(metas.map((item) => item.content), ['#ffffff', '#11151e']);
});
test('念给读屏的文字：缺数和隐藏都说得出来，隐藏后没有数字', () => {
  assert.equal(spoken(createFormat(false).cash(1234.5)), '¥1,234.50'); assert.equal(spoken(createFormat(false).cash(null)), '暂缺');
  assert.equal(spoken(createFormat(true).cash(1234.5)), '金额已隐藏'); assert.equal(spoken(html`<b>甲</b>乙`), '甲乙');
});
