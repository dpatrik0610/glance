type Tile = { index: number; left: number; top: number; width: number; height: number };

// Add items to each row while its worst aspect ratio improves.
export function treemap(entries: { bytes: number }[], aspect = 1) {
  const tiles: Tile[] = [];
  const items = entries.map(({ bytes }, index) => ({ index, bytes }))
    .filter(item => item.bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const total = items.reduce((sum, item) => sum + item.bytes, 0);
  const unit = aspect / total;
  let left = 0, top = 0, width = aspect, height = 1;

  for (let first = 0; first < items.length;) {
    const side = Math.min(width, height);
    if (side <= 0) break;
    let area = items[first].bytes * unit;
    const max = area;
    const ratio = (sum: number, min: number) => {
      const squared = (sum / side) ** 2;
      return Math.max(max / squared, squared / min);
    };
    let worst = ratio(area, area);
    let end = first + 1;
    for (; end < items.length; end++) {
      const next = items[end].bytes * unit;
      const nextWorst = ratio(area + next, next);
      if (nextWorst > worst) break;
      area += next;
      worst = nextWorst;
    }

    const column = width >= height;
    const thickness = end === items.length ? (column ? width : height) : area / side;
    let along = 0;
    for (let i = first; i < end; i++) {
      const length = i === end - 1 ? side - along : items[i].bytes * unit / thickness;
      tiles.push({
        index: items[i].index,
        left: (left + (column ? 0 : along)) * 100 / aspect,
        top: (top + (column ? along : 0)) * 100,
        width: (column ? thickness : length) * 100 / aspect,
        height: (column ? length : thickness) * 100,
      });
      along += length;
    }
    if (column) { left += thickness; width -= thickness; }
    else { top += thickness; height -= thickness; }
    first = end;
  }
  return tiles;
}
