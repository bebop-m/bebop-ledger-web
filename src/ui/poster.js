/* 分享图的画法（G2，环形图 J2）。只认传进来的几行字、柱子和比例，不碰账本。画布画出来的 PNG 不带拍摄信息、地址和文件来源。
   没有环形图时图的大小和内容不变；有的话接在下面，图跟着变长。 */
const [WIDTH, BASE, SCALE] = [360, 450, 3];
const PAD = 28;

/* 柱子从零线往上下画。room 是最高和最低加起来能占的高度。rate 为 null 是遮住了，全都一样矮 */
export function barsOf(list, room) {
  const hidden = list.some(({ rate }) => rate === null);
  const values = list.map(({ rate }) => (hidden ? 0 : rate));
  const [high, low] = [Math.max(0, ...values), Math.min(0, ...values)];
  const scale = high - low ? room / (high - low) : 0;
  const zero = hidden || !scale ? room : high * scale;
  return { zero, bars: list.map(({ label }, index) => { const up = values[index] * scale; return { label, up: up > 0 ? Math.max(3, up) : up < 0 ? up : 3, size: Math.max(3, Math.abs(up)) }; }) };
}

/* 环形图。每段给一条路径，页面的 SVG 和画布用同一条。从十二点起顺时针，段与段之间留一道缝 */
export const RING = { size: 176, width: 25, gap: 2 };
export function ringOf(rows) {
  const [middle, outer] = [RING.size / 2, RING.size / 2]; const inner = outer - RING.width;
  const at = (radius, turn) => `${(middle + radius * Math.sin(turn)).toFixed(3)} ${(middle - radius * Math.cos(turn)).toFixed(3)}`;
  const shown = rows.filter(({ tenths }) => tenths > 0);
  if (shown.length === 1) { const whole = (radius, way) => `M${at(radius, 0)}A${radius} ${radius} 0 1 ${way} ${at(radius, Math.PI)}A${radius} ${radius} 0 1 ${way} ${at(radius, 0)}Z`; return rows.map(({ tenths }) => (tenths > 0 ? whole(outer, 1) + whole(inner, 0) : '')); }
  let from = 0;
  return rows.map(({ tenths }) => {
    if (!(tenths > 0)) return '';
    const [start, end] = [from, from += tenths / 1000 * Math.PI * 2];
    // 缝按宽度算，里外两圈一样宽；太小的一段少留一点，至少看得见
    const cut = (radius) => Math.min(RING.gap / 2 / radius, (end - start) * 0.3);
    const [a, b, c, d] = [start + cut(outer), end - cut(outer), end - cut(inner), start + cut(inner)]; const big = b - a > Math.PI ? 1 : 0;
    return `M${at(outer, a)}A${outer} ${outer} 0 ${big} 1 ${at(outer, b)}L${at(inner, c)}A${inner} ${inner} 0 ${big} 0 ${at(inner, d)}Z`;
  });
}
/* 第几段用哪个颜色。同一色从深到浅，黑白也分得出先后；其余是空心的 */
export const toneOf = ({ rest }, index) => (rest ? 'rest' : `rank${index + 1}`);

const LOGO = ['M2 5a3 3 0 0 1 3-3h10a6 6 0 0 1 3.6 10.8 5 5 0 0 1-2 9.2H5a3 3 0 0 1-3-3Z', 'M7 8h8M7 12h5M7 16h9'];

const LINE = 18;
const ROW = 27;
/* 一行放不下就折成两行，再放不下才省略 */
function folded(text, fits) {
  const lines = ['']; const letters = [...text];
  for (const [index, letter] of letters.entries()) {
    if (fits(lines.at(-1) + letter)) { lines[lines.length - 1] += letter; continue; }
    if (lines.length === 2) { let own = lines[1]; while (own && !fits(`${own}…`)) own = [...own].slice(0, -1).join(''); lines[1] = `${own}…`; break; }
    lines.push(index ? letter.trimStart() : letter);
  }
  return lines;
}

export async function drawPoster({ title, span, main, mainNote, bars: list, figures, ring = null }) {
  const canvas = document.createElement('canvas');
  const pen = canvas.getContext('2d');
  const face = getComputedStyle(document.documentElement).getPropertyValue('--font').trim();
  pen.font = `400 13px ${face}`;
  const rows = ring ? ring.rows.map((item) => ({ ...item, lines: folded(item.label, (text) => pen.measureText(text).width <= WIDTH - PAD * 2 - 22 - 58) })) : [];
  const extra = ring ? 24 + RING.size + 22 + rows.reduce((sum, { lines }) => sum + ROW + (lines.length - 1) * LINE, 0) + 10 : 0;
  const HEIGHT = BASE + extra;
  [canvas.width, canvas.height] = [WIDTH * SCALE, HEIGHT * SCALE];
  pen.scale(SCALE, SCALE);
  const style = getComputedStyle(document.documentElement);
  const color = (name) => style.getPropertyValue(name).trim();
  const font = (size, weight = 400) => { pen.font = `${weight} ${size}px ${color('--font')}`; };
  const write = (text, x, y, { size, weight, tint = '--ink', align = 'left', most = WIDTH - PAD * 2 }) => {
    pen.fillStyle = color(tint); pen.textAlign = align;
    let own = size; font(own, weight);
    while (pen.measureText(text).width > most && own > 9) { own -= 1; font(own, weight); }
    pen.fillText(text, x, y);
  };

  // 底色：定稿的 160 度渐变，到 77% 处变成纸面
  const angle = 160 * Math.PI / 180;
  const [dx, dy] = [Math.sin(angle), -Math.cos(angle)];
  const reach = (Math.abs(WIDTH * dx) + Math.abs(HEIGHT * dy)) / 2;
  const wash = pen.createLinearGradient(WIDTH / 2 - dx * reach, HEIGHT / 2 - dy * reach, WIDTH / 2 + dx * reach, HEIGHT / 2 + dy * reach);
  wash.addColorStop(0, color('--tint')); wash.addColorStop(0.77, color('--base')); wash.addColorStop(1, color('--base'));
  pen.fillStyle = wash; pen.fillRect(0, 0, WIDTH, HEIGHT);

  pen.save(); pen.translate(PAD - 2, PAD - 6);
  pen.fillStyle = color('--blue'); pen.fill(new Path2D(LOGO[0]));
  pen.strokeStyle = color('--base'); pen.lineWidth = 2.1; pen.lineCap = 'round'; pen.stroke(new Path2D(LOGO[1]));
  pen.restore();
  write('波普账本', PAD + 29, PAD + 11, { size: 14, weight: 500 });

  write(title, PAD, 98, { size: 25, weight: 650 });
  write(span, PAD, 121, { size: 13, tint: '--sub' });
  if (main) { write(main, PAD, 180, { size: 43, weight: 650, tint: '--blue' }); write(mainNote, PAD, 201, { size: 13, tint: '--sub' }); }

  const room = 100;
  const { bars, zero } = barsOf(list, room);
  const top = 232;
  bars.forEach((bar, index) => {
    const middle = PAD + (WIDTH - PAD * 2) * (index + 0.5) / bars.length;
    const down = bar.up < 0;
    pen.fillStyle = color(index === bars.length - 1 ? '--line' : '--pale');
    pen.beginPath(); pen.roundRect(middle - 22.5, top + zero - Math.max(0, bar.up), 45, bar.size, down ? [0, 0, 7, 7] : [7, 7, 0, 0]); pen.fill();
    write(bar.label, middle, top + room + 20, { size: 13, tint: '--sub', align: 'center' });
  });
  pen.fillStyle = color('--border'); pen.fillRect(PAD, 366, WIDTH - PAD * 2, 1);
  figures.forEach(([name, value], index) => {
    const right = index > 0;
    write(name, right ? WIDTH - PAD : PAD, 391, { size: 12.5, tint: '--sub', align: right ? 'right' : 'left' });
    write(value, right ? WIDTH - PAD : PAD, 414, { size: 18, weight: 600, align: right ? 'right' : 'left', most: (WIDTH - PAD * 2) / 2 - 8 });
  });
  if (ring) {
    const head = 438; const [left, over] = [(WIDTH - RING.size) / 2, head + 24];
    pen.fillStyle = color('--border'); pen.fillRect(PAD, head, WIDTH - PAD * 2, 1);
    pen.save(); pen.translate(left, over);
    ringOf(rows).forEach((path, index) => {
      if (!path) return;
      const shape = new Path2D(path); const tone = toneOf(rows[index], index);
      pen.fillStyle = color(`--${tone}`); pen.fill(shape);
      if (tone === 'rest') { pen.save(); pen.clip(shape); pen.strokeStyle = color('--sub'); pen.lineWidth = 2; pen.stroke(shape); pen.restore(); }
    });
    pen.restore();
    write('股票持仓', WIDTH / 2, over + RING.size / 2 - 1, { size: 15, weight: 600, align: 'center', most: 110 });
    write(ring.date, WIDTH / 2, over + RING.size / 2 + 18, { size: 12.5, tint: '--sub', align: 'center', most: 110 });
    let y = over + RING.size + 22;
    rows.forEach((item, index) => {
      const tone = toneOf(item, index);
      pen.beginPath(); pen.roundRect(PAD, y + 4, 11, 11, 3); pen.fillStyle = color(`--${tone}`); pen.fill();
      if (tone === 'rest') { pen.beginPath(); pen.roundRect(PAD + 0.5, y + 4.5, 10, 10, 2.5); pen.strokeStyle = color('--sub'); pen.lineWidth = 1; pen.stroke(); }
      item.lines.forEach((text, turn) => write(text, PAD + 22, y + 14 + turn * LINE, { size: 13 }));
      write(item.share, WIDTH - PAD, y + 14, { size: 13.5, weight: 600, align: 'right', most: 56 });
      y += ROW + (item.lines.length - 1) * LINE;
    });
  }
  return new Promise((resolve, reject) => { canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('没有生成图片'))), 'image/png'); });
}
