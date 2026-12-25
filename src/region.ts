export type Region = [number, number, number, number];

function clampPercent(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 100);
}

/**
 * Returns a human-readable position within a figure (e.g. "top-left", "center", "middle-right")
 * for a normalized ellipse [centerX, centerY, radiusX, radiusY] in [0, 1].
 */
export function formatRegionArea(region: Region): string {
  const [cx, cy] = region;
  const horiz = cx < 1 / 3 ? "left" : cx > 2 / 3 ? "right" : "center";
  const vert = cy < 1 / 3 ? "top" : cy > 2 / 3 ? "bottom" : "middle";
  return vert === "middle" && horiz === "center" ? "center" : `${vert}-${horiz}`;
}

/**
 * Formats a normalized ellipse region [cx, cy, rx, ry] so humans and agents
 * can immediately tell where on the figure the circled area is located.
 */
export function formatRegionDescription(region: Region): string {
  const [cx, cy, rx, ry] = region;
  const left = clampPercent(cx - rx);
  const right = clampPercent(cx + rx);
  const top = clampPercent(cy - ry);
  const bottom = clampPercent(cy + ry);
  return `${formatRegionArea(region)} (x ${left}%–${right}% from left, y ${top}%–${bottom}% from top)`;
}

/**
 * Extended description including exact ellipse center & radii percentages for agent exports.
 */
export function formatRegionDetail(region: Region): string {
  const [cx, cy, rx, ry] = region;
  return `${formatRegionDescription(region)}; ellipse center (${clampPercent(cx)}%, ${clampPercent(cy)}%), radii (${clampPercent(rx)}% x ${clampPercent(ry)}% of figure)`;
}
