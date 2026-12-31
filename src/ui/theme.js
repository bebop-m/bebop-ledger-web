/* 外观：跟随系统、浅色或深色。只改这一页的样式，选了什么由外壳记在设备偏好里。 */
export const THEMES = [['auto', '跟随系统'], ['light', '浅色'], ['dark', '深色']];
const BASE = { light: '#ffffff', dark: '#11151e' };

export const themeOf = (value) => (Object.hasOwn(BASE, value ?? '') ? value : 'auto');

export function applyTheme(value, doc = document) {
  const theme = themeOf(value);
  if (theme === 'auto') delete doc.documentElement.dataset.theme; else doc.documentElement.dataset.theme = theme;
  // 顶栏贴着系统状态栏，两者同色
  doc.querySelectorAll('meta[name="theme-color"]').forEach((node) => { node.content = BASE[theme === 'auto' ? (node.media.includes('dark') ? 'dark' : 'light') : theme]; });
  return theme;
}
