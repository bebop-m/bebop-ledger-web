/* 两轮是否一致：逐个字段比较新旧两侧的完整结果。
   只比计数和差异列表不够，新版新增的字段两者都不体现，变了也看不出来。 */
export function compareFields(first, second) {
  return [...new Set([...Object.keys(first), ...Object.keys(second)])].sort()
    .filter((path) => !(path in first) || !(path in second) || !Object.is(first[path], second[path]));
}

/* 每轮是 [{ id, before, now }]。返回不一致的位置，空数组才算一致。 */
export function compareRounds(first, second) {
  const changes = [];
  const ids = [...new Set([...first, ...second].map((item) => item.id))];
  ids.forEach((id) => {
    const [one, two] = [first, second].map((round) => round.find((item) => item.id === id));
    if (!one || !two) { changes.push({ id, side: '整份', path: '' }); return; }
    [['旧侧', 'before'], ['新侧', 'now']].forEach(([side, key]) => compareFields(one[key], two[key]).forEach((path) => changes.push({ id, side, path })));
  });
  return changes;
}

/* 自检：只改第二轮的一个字段，两侧各试一次，都必须被发现。 */
export function probeRounds(round, probes) {
  return probes.map(({ id, side, path }) => {
    const target = round.find((item) => item.id === id);
    const value = target?.[side][path];
    if (typeof value !== 'number') return { id, side, path, found: false };
    const altered = round.map((item) => (item === target ? { ...item, [side]: { ...item[side], [path]: value + 0.01 } } : item));
    const found = compareRounds(round, altered);
    return { id, side, path, found: found.length === 1 && found[0].path === path };
  });
}
