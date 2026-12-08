// Floating scrollbars, for every scrolling box of the app at once.
//
// The native bars are hidden (styles.css): they take room and shift the layout when they appear.
// Instead one thin thumb floats over the box being scrolled (or hovered near its right edge),
// fades out when it is left alone, as on macOS, and can be dragged.

const EDGE = 3; // gap between the thumb and the box's edges
const WIDTH = 6; // thumb width, in step with .overlay-thumb
const MIN_HEIGHT = 28;
const HOVER_ZONE = 16; // pointer this close to the right edge shows the thumb
const IDLE_MS = 900;

function canScroll(el: Element): el is HTMLElement {
  if (!(el instanceof HTMLElement) || el.scrollHeight <= el.clientHeight + 1) return false;
  const y = getComputedStyle(el).overflowY;
  return y === 'auto' || y === 'scroll';
}

function scrollingBoxAt(node: EventTarget | null): HTMLElement | null {
  for (let el = node instanceof Element ? node : null; el; el = el.parentElement) if (canScroll(el)) return el;
  return null;
}

export function installOverlayScrollbars() {
  const thumb = document.createElement('div');
  thumb.className = 'overlay-thumb';
  thumb.setAttribute('aria-hidden', 'true');
  document.body.append(thumb);

  let box: HTMLElement | null = null;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let drag: { y: number; top: number; perPx: number } | null = null;
  let overThumb = false;

  /** Track and thumb geometry of the current box, in viewport pixels. */
  const measure = (el: HTMLElement) => {
    const r = el.getBoundingClientRect();
    const track = el.clientHeight - 2 * EDGE;
    const height = Math.max(MIN_HEIGHT, track * (el.clientHeight / el.scrollHeight));
    const range = el.scrollHeight - el.clientHeight;
    return { r, track, height, range };
  };

  const place = () => {
    if (!box || !box.isConnected || !canScroll(box)) {
      thumb.classList.remove('on');
      return;
    }
    const { r, track, height, range } = measure(box);
    const top = r.top + box.clientTop + EDGE + (track - height) * (range ? box.scrollTop / range : 0);
    thumb.style.left = `${r.left + box.clientLeft + box.clientWidth - EDGE - WIDTH}px`;
    thumb.style.top = `${top}px`;
    thumb.style.height = `${height}px`;
  };

  const fadeLater = () => {
    clearTimeout(idle);
    idle = setTimeout(() => {
      if (!drag && !overThumb) thumb.classList.remove('on');
    }, IDLE_MS);
  };

  const show = (el: HTMLElement) => {
    box = el;
    place();
    thumb.classList.add('on');
    fadeLater();
  };

  // At most one measure per frame: scroll and pointer events come much faster than the screen.
  let frame = 0;
  let pending: (() => void) | null = null;
  const later = (job: () => void) => {
    pending = job;
    if (!frame) frame = requestAnimationFrame(() => {
      frame = 0;
      const run = pending;
      pending = null;
      run?.();
    });
  };

  document.addEventListener('scroll', (e) => {
    const el = e.target;
    if (el instanceof HTMLElement) later(() => canScroll(el) && show(el));
  }, true);

  document.addEventListener('pointermove', (e) => {
    // A button held (a slider, a drag): nothing to show, and no layout to force.
    if (drag || e.buttons !== 0 || e.target === thumb) return;
    const { target, clientX } = e;
    later(() => {
      const el = scrollingBoxAt(target);
      if (el && clientX >= el.getBoundingClientRect().right - HOVER_ZONE) show(el);
    });
  }, { passive: true });

  window.addEventListener('resize', place);

  thumb.addEventListener('pointerenter', () => { overThumb = true; });
  thumb.addEventListener('pointerleave', () => {
    overThumb = false;
    fadeLater();
  });
  thumb.addEventListener('pointerdown', (e) => {
    if (!box || e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    thumb.setPointerCapture(e.pointerId);
    const { track, height, range } = measure(box);
    drag = { y: e.clientY, top: box.scrollTop, perPx: range / Math.max(1, track - height) };
    thumb.classList.add('drag');
  });
  thumb.addEventListener('pointermove', (e) => {
    if (drag && box) box.scrollTop = drag.top + (e.clientY - drag.y) * drag.perPx;
  });
  const endDrag = () => {
    drag = null;
    thumb.classList.remove('drag');
    fadeLater();
  };
  thumb.addEventListener('pointerup', endDrag);
  thumb.addEventListener('pointercancel', endDrag);
}
