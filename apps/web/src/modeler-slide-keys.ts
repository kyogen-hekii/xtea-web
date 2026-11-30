import type { KeyboardEvent } from 'react';
import { acceptsRuntimeKey } from './runtime-controls';

/** Slides use plain arrows, or Shift+Arrow for the first/last frame. Leave
 * editable controls, scroll regions and keys handled by a child alone. */
export function modelerSlideKey(event: KeyboardEvent<HTMLElement>, current: number, last: number) {
  if (
    event.defaultPrevented ||
    !acceptsRuntimeKey(event) ||
    event.altKey ||
    event.ctrlKey ||
    event.metaKey ||
    (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') ||
    (event.target instanceof Element &&
      event.target.closest('input, textarea, select, [contenteditable], .scroll-region'))
  )
    return;
  event.preventDefault();
  const right = event.key === 'ArrowRight';
  return event.shiftKey
    ? right
      ? last
      : 0
    : Math.min(last, Math.max(0, current + (right ? 1 : -1)));
}
