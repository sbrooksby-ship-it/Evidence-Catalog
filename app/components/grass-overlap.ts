export function grassOverlapClip(card: DOMRectReadOnly, layer: DOMRectReadOnly): string {
  const left = Math.max(0, card.left - layer.left);
  const right = Math.min(layer.width, card.right - layer.left);
  const top = Math.max(0, card.bottom - layer.top - 14);
  const bottom = Math.min(layer.height, card.bottom - layer.top + 4);
  return right > left && bottom > top
    ? `inset(${top}px ${layer.width - right}px ${layer.height - bottom}px ${left}px)`
    : "inset(100%)";
}
