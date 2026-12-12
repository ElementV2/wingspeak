import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { MIN_DB, NAME_MAX } from '../../shared/types.ts';
import { useSnap } from './api.ts';
import { fmtDb } from './format.ts';

// ───────────── icons (SF Symbols–like strokes) ─────────────

const paths = {
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z M19 10v2a7 7 0 0 1-14 0v-2 M12 19v3',
  micOff: 'M2 2l20 20 M18.89 13.23A7.12 7.12 0 0 0 19 12v-2 M5 10v2a7 7 0 0 0 12 5 M15 9.34V5a3 3 0 0 0-5.68-1.33 M9 9v3a3 3 0 0 0 5.12 2.12 M12 19v3',
  ear: 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3',
  earOff: 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 15.36-6.36 M21 12v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3 M2 2l20 20',
  speakerX: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z M15.5 9.5l5 5 M20.5 9.5l-5 5',
  speakerWave: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z M15.5 9a4.2 4.2 0 0 1 0 6 M18 6.5a7.8 7.8 0 0 1 0 11',
  gear: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  plus: 'M12 5v14 M5 12h14',
  more: 'M6 12h.01 M12 12h.01 M18 12h.01',
  chevron: 'M9 6l6 6-6 6',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  pencil: 'M4 20h4L19 9l-4-4L4 16z M13.5 6.5l4 4',
  arrowLeft: 'M19 12H5 M11 6l-6 6 6 6',
  arrowRight: 'M5 12h14 M13 6l6 6-6 6',
  leave: 'M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4 M16 17l5-5-5-5 M21 12H9',
  updown: 'M8 9.5l4-4 4 4 M8 14.5l4 4 4-4',
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Z M15.5 15.5 20 20',
  trash: 'M5 7h14 M10 7V5h4v2 M7 7l1 12h8l1-12',
  wand: 'M5 19 15 9 M14 5l1 2 2 1-2 1-1 2-1-2-2-1 2-1z M18.5 12.5l.5 1 1 .5-1 .5-.5 1-.5-1-1-.5 1-.5z',
  copy: 'M9 9h10v10H9z M5 15V5h10',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  person: 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z M4.5 20a7.5 7.5 0 0 1 15 0',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3 M5.5 11h13v9h-13z',
  download: 'M12 4v11 M7.5 10.5 12 15l4.5-4.5 M5 19h14',
  house: 'M4 11.5 12 5l8 6.5 M6.5 10v9h11v-9 M10 19v-5h4v5',
  sliders: 'M7 4v16 M17 4v16 M12 4v16 M5 15h4 M10 8h4 M15 13h4',
  bookmark: 'M7 4h10v16l-5-4-5 4z',
  list: 'M9 7h11 M9 12h11 M9 17h11 M4.5 7h.01 M4.5 12h.01 M4.5 17h.01',
  plug: 'M12 22v-5 M9 8V2 M15 8V2 M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8Z',
  globe: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z M3 12h18 M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9 M12 3c-2.5 2.6-3.7 5.6-3.7 9s1.2 6.4 3.7 9',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16, stroke = 1.8, style }: { name: IconName; size?: number; stroke?: number; style?: CSSProperties }) {
  const dots = name === 'more';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={dots ? 3.2 : stroke}
      strokeLinecap="round" strokeLinejoin="round" style={style} aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}

// ───────────── controls ─────────────

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className={`toggle${on ? ' on' : ''}`} onClick={() => onChange(!on)} />
  );
}

/** Knob diameter, in step with .slider .knob in styles.css. */
const KNOB = 20;

/**
 * The FluxOMT slider. The value lives here while dragging and goes out at most every 40 ms,
 * then once more on release, so a fader drag stays smooth without flooding the console.
 * Keyboard: ← → ↑ ↓ (Shift: 6 dB), Page ↑ ↓ (6 dB), Home, End; double click: 0 dB.
 */
function Slider({ value, min, max, onChange, disabled, label, curve = 'linear', format }: {
  value: number;
  min: number;
  max: number;
  onChange: (v: number, final: boolean) => void;
  disabled?: boolean;
  label: string;
  curve?: 'linear' | 'fader';
  format?: (v: number) => string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [local, setLocal] = useState<number | null>(null);
  const dragging = useRef(false);
  const last = useRef(0);
  // What is shown, always within the scale (a cut level arrives as −144 and sits at the bottom).
  const shown = Math.max(min, Math.min(max, local ?? value));
  // After release the released value stays shown until the server confirms it (or 1 s passes).
  useEffect(() => {
    if (!dragging.current) setLocal(null);
  }, [value]);
  useEffect(() => {
    if (local === null || dragging.current) return;
    const t = setTimeout(() => setLocal(null), 1000);
    return () => clearTimeout(t);
  }, [local]);
  // "fader": more travel near 0 dB, like a console fader (−∞ is the far left).
  const toPos = (v: number) => {
    if (curve === 'linear') return (v - min) / (max - min);
    if (v <= min) return 0;
    return Math.pow((v - min) / (max - min), 2.2);
  };
  const fromPos = (p: number) => {
    p = Math.max(0, Math.min(1, p));
    if (curve === 'linear') return min + p * (max - min);
    return min + Math.pow(p, 1 / 2.2) * (max - min);
  };
  const snap = (v: number) => {
    const r = Math.round(v * 2) / 2;
    return Math.abs(r) < 0.75 ? 0 : r; // a little magnet at 0 dB
  };
  // The knob's centre travels inside the slider (half a knob from each end): it never sticks out.
  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return snap(fromPos((clientX - r.left - KNOB / 2) / (r.width - KNOB)));
  };
  const emit = (v: number, final: boolean) => {
    const now = performance.now();
    if (final || now - last.current > 40) {
      last.current = now;
      onChange(v, final);
    }
  };
  /** A new value: shown at once, sent live (throttled), and for good when final. */
  const set = (v: number, final: boolean) => {
    setLocal(v);
    emit(v, final);
  };
  const pos = Math.max(0, Math.min(1, toPos(shown)));
  return (
    <div
      ref={ref}
      className={`slider${disabled ? ' disabled' : ''}`}
      role="slider"
      title={disabled ? undefined : 'Double-clic : 0 dB'}
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-disabled={disabled || undefined}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(shown * 10) / 10}
      aria-valuetext={format ? format(shown) : String(shown)}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.stopPropagation();
        (e.target as Element).setPointerCapture?.(e.pointerId);
        dragging.current = true;
        set(at(e.clientX), false);
      }}
      onPointerMove={(e) => dragging.current && set(at(e.clientX), false)}
      onPointerUp={(e) => {
        if (!dragging.current) return;
        dragging.current = false;
        set(at(e.clientX), true);
      }}
      onPointerCancel={() => {
        dragging.current = false;
        setLocal(null);
      }}
      onDoubleClick={() => !disabled && set(0, true)}
      onKeyDown={(e) => {
        if (disabled) return;
        const step = e.shiftKey ? 6 : 1;
        let next: number;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') next = shown + step;
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') next = shown - step;
        else if (e.key === 'PageUp') next = shown + 6;
        else if (e.key === 'PageDown') next = shown - 6;
        else if (e.key === 'Home') next = min;
        else if (e.key === 'End') next = max;
        else return;
        e.preventDefault();
        set(Math.max(min, Math.min(max, next)), true);
      }}
    >
      <div className="track" />
      <div className="fill" style={{ '--p': pos } as CSSProperties} />
      <div className="knob" style={{ '--p': pos } as CSSProperties} />
    </div>
  );
}

/**
 * Every volume in WingSpeak uses this one scale: a console fader curve from −∞ to +10 dB, so 0 dB
 * sits at the same place on every slider. All the way down is −∞ (sent as MIN_DB, −144 dB).
 */
export function DbSlider({ value, onChange, disabled, label }: {
  value: number | null | undefined;
  onChange: (db: number, final: boolean) => void;
  disabled?: boolean;
  label: string;
}) {
  return (
    <Slider label={label} value={value ?? -90} min={-90} max={10} curve="fader" format={fmtDb} disabled={disabled}
      onChange={(db, final) => onChange(db <= -89.5 ? MIN_DB : db, final)} />
  );
}

const MUTE_ICONS: Record<'speaker' | 'mic' | 'ear', [IconName, IconName]> = {
  speaker: ['speakerWave', 'speakerX'],
  mic: ['mic', 'micOff'],
  ear: ['ear', 'earOff'],
};

/**
 * The FluxOMT cut button: neutral when live, red when cut. Small in rows (an ear's speaker), big in
 * the participant's bar (their mic and their headphones).
 */
export function Mute({ on, onClick, label, big, icon = 'speaker', disabled }: {
  on: boolean;
  onClick: () => void;
  label: string;
  big?: boolean;
  icon?: 'speaker' | 'mic' | 'ear';
  disabled?: boolean;
}) {
  return (
    <button type="button" className={`${big ? 'big-toggle' : 'mute'}${on ? ' on' : ''}`} aria-pressed={on} aria-label={label}
      title={label} onClick={onClick} disabled={disabled} onPointerDown={(e) => e.stopPropagation()}>
      <Icon name={MUTE_ICONS[icon][on ? 1 : 0]} size={big ? 20 : 15} stroke={2} />
    </button>
  );
}

/**
 * Segmented buttons: one choice among a few (radios), or the tabs of a sheet. One stop for Tab,
 * the arrows move the choice, as in macOS.
 */
export function Segmented<T extends string>({ value, options, onChange, label, small, tabs }: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
  small?: boolean;
  tabs?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  const pick = (k: number) => {
    const n = (k + options.length) % options.length;
    onChange(options[n]![0]);
    group.current?.querySelectorAll<HTMLButtonElement>('button')[n]?.focus();
  };
  const at = options.findIndex(([v]) => v === value);
  return (
    <div ref={group} className={`segmented${small ? ' small' : ''}`} role={tabs ? 'tablist' : 'radiogroup'} aria-label={label}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight' || e.key === 'ArrowDown') pick(at + 1);
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') pick(at - 1);
        else return;
        e.preventDefault();
      }}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role={tabs ? 'tab' : 'radio'} tabIndex={v === value ? 0 : -1}
          {...(tabs ? { 'aria-selected': v === value } : { 'aria-checked': v === value })}
          className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

// ───────────── layers: sheets, menus, lists, popovers ─────────────

/** A ref that always holds the latest value: listeners registered once still call the current callback. */
function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/** Open layers, the last one on top: Escape closes only that one. */
const layers: object[] = [];

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), select, textarea, a[href], [tabindex]:not([tabindex="-1"])';

/** The open layers and what had the focus when each one opened. */
const openers: { layer: RefObject<HTMLElement | null>; before: HTMLElement | null }[] = [];

/**
 * Focus goes back where it was when the layer opened (the button that opened it), unless what the
 * layer did already put it somewhere else ("Renommer…" opens a field: the field keeps it). A layer
 * opened from another one (a sheet from a menu item) gives it back to what opened that one.
 */
function useFocusReturn(layer: RefObject<HTMLElement | null>) {
  // Taken while drawing, before anything in the new layer could take the focus (autoFocus).
  const [before] = useState(() => {
    let el = document.activeElement as HTMLElement | null;
    for (let k = openers.length - 1; k >= 0; k--) if (el && openers[k]!.layer.current?.contains(el)) el = openers[k]!.before;
    return el;
  });
  useEffect(() => {
    const me = { layer, before };
    openers.push(me);
    const el = layer.current;
    return () => {
      openers.splice(openers.indexOf(me), 1);
      // Still in the page: not really closed (React's development double run).
      if (el?.isConnected) return;
      const now = document.activeElement;
      const stillHere = !now || now === document.body || !!el?.contains(now);
      if (stillHere && before?.isConnected) before.focus();
    };
  }, []);
}

/** The click that closes a menu does nothing else (as on macOS): on its button, it does not open it again. */
function swallowClickOn(target: EventTarget | null) {
  const stop = (e: Event) => {
    if (e.target !== target) return done();
    e.stopPropagation();
    e.preventDefault();
    done();
  };
  const done = () => {
    window.removeEventListener('click', stop, true);
    clearTimeout(timer);
  };
  window.addEventListener('click', stop, true);
  const timer = setTimeout(done, 600);
}

/** Escape closes (the top layer only); with a panel, so does a press anywhere outside it. */
function useDismiss(onClose: () => void, panel?: RefObject<HTMLElement | null>) {
  // The latest onClose, without re-registering: a layer keeps its place in the stack while it is open.
  const close = useLatest(onClose);
  useEffect(() => {
    const me = {};
    layers.push(me);
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || layers[layers.length - 1] !== me) return;
      e.stopPropagation();
      close.current();
    };
    const down = (e: PointerEvent) => {
      if (!panel || panel.current?.contains(e.target as Node)) return;
      close.current();
      if (e.button === 0) swallowClickOn(e.target);
    };
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', down, true);
    return () => {
      layers.splice(layers.indexOf(me), 1);
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', down, true);
    };
  }, [panel]);
}

export function Sheet({ title, children, footer, onClose, narrow, medium, head, fixed }: {
  title: string;
  children: ReactNode;
  footer?: ReactNode;
  onClose: () => void;
  narrow?: boolean;
  medium?: boolean;
  head?: ReactNode;
  /** Same size whatever the content (tabbed sheets: the tabs never move). */
  fixed?: boolean;
}) {
  const sheet = useRef<HTMLDivElement>(null);
  const titleId = useId();
  useDismiss(onClose);
  useFocusReturn(sheet);
  // Focus starts inside (on a field that asked for it, else on the sheet itself).
  useEffect(() => {
    if (!sheet.current?.contains(document.activeElement)) sheet.current?.focus();
  }, []);
  return createPortal(
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={sheet} className={`sheet${narrow ? ' narrow' : ''}${medium ? ' medium' : ''}${fixed ? ' fixed' : ''}`}
        role="dialog" aria-modal aria-labelledby={titleId} tabIndex={-1}
        onKeyDown={(e) => {
          // Tab stays inside the sheet (it is modal).
          if (e.key !== 'Tab' || !sheet.current) return;
          const all = [...sheet.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
          if (!all.length) return;
          const first = all[0]!;
          const last = all[all.length - 1]!;
          if (e.shiftKey && (document.activeElement === first || document.activeElement === sheet.current)) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }}>
        <div className="sheet-head">
          <div id={titleId}>{title}</div>
          {head}
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

/** Under an element (aligned on its left or right edge), above it when there is no room below. */
function placeUnder(anchor: DOMRect, size: DOMRect, align: 'left' | 'right') {
  const x = align === 'left' ? anchor.left : anchor.right - size.width;
  const left = Math.max(8, Math.min(x, window.innerWidth - size.width - 8));
  const below = anchor.bottom + 4;
  return { left, top: below + size.height > window.innerHeight - 8 ? Math.max(8, anchor.top - size.height - 4) : below };
}

/**
 * A panel over the page (menus, lists, popovers): placed from its measured size before it is painted,
 * so it always fits in the window; closed by Escape, a click outside, a resize or a scroll of the page.
 */
function Floating({ at, place, onClose, className, role, label, focus, children }: {
  /** What it is attached to: it is placed again when this changes. */
  at: unknown;
  /** Where the keyboard starts once the panel is placed (it cannot take focus while hidden). */
  focus: string;
  place: (size: DOMRect) => { left: number; top: number };
  onClose: () => void;
  className: string;
  role: string;
  label?: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const r = ref.current?.getBoundingClientRect();
    if (r) setPos(place(r));
    // Placed again only when what it is attached to moves, not on every render.
  }, [at]);
  const placed = pos !== null;
  useEffect(() => {
    if (placed) ref.current?.querySelector<HTMLElement>(focus)?.focus();
  }, [placed]);
  useDismiss(onClose, ref);
  useFocusReturn(ref);
  // What it is attached to moved away: the panel goes rather than float detached.
  const close = useLatest(onClose);
  useEffect(() => {
    const gone = () => close.current();
    const scrolled = (e: Event) => !ref.current?.contains(e.target as Node) && close.current();
    window.addEventListener('resize', gone);
    window.addEventListener('scroll', scrolled, true);
    return () => {
      window.removeEventListener('resize', gone);
      window.removeEventListener('scroll', scrolled, true);
    };
  }, []);
  return createPortal(
    // React events bubble through portals: a press or a right click in the panel must not reach
    // the row it was opened from (and start dragging it, or open another menu).
    <div className={className} ref={ref} role={role} aria-label={label} style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}
      onPointerDown={(e) => e.stopPropagation()} onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}>
      {children}
    </div>,
    document.body,
  );
}

export interface MenuItem {
  label?: string;
  icon?: IconName;
  danger?: boolean;
  onClick?: () => void;
  separator?: boolean;
  swatches?: { colors: string[]; names?: string[]; current?: number; onPick: (i: number) => void };
}

/** No separator at either end, nor two in a row (items that depend on the context may be missing). */
function tidy(items: MenuItem[]): MenuItem[] {
  const out: MenuItem[] = [];
  for (const it of items) {
    if (it.separator && (!out.length || out[out.length - 1]!.separator)) continue;
    out.push(it);
  }
  while (out.length && out[out.length - 1]!.separator) out.pop();
  return out;
}

/** Arrow keys walk the items of a menu (first and last wrap), Home and End jump. */
function menuKeys(e: ReactKeyboardEvent<HTMLElement>) {
  const items = [...e.currentTarget.querySelectorAll<HTMLElement>('[role^="menuitem"]')];
  const k = items.indexOf(document.activeElement as HTMLElement);
  let next: number;
  if (e.key === 'ArrowDown') next = k + 1;
  else if (e.key === 'ArrowUp') next = k - 1;
  else if (e.key === 'Home') next = 0;
  else if (e.key === 'End') next = items.length - 1;
  else return;
  e.preventDefault();
  items[(next + items.length) % items.length]?.focus();
}

/** A small macOS-style menu under an element (above it when there is no room below). */
export function Menu({ anchor, items, onClose, label = 'Menu' }: { anchor: DOMRect; items: MenuItem[]; onClose: () => void; label?: string }) {
  return (
    <Floating className="menu" role="presentation" onClose={onClose} at={anchor} place={(r) => placeUnder(anchor, r, 'right')}
      focus='[role^="menuitem"]'>
      <div role="menu" aria-label={label} onKeyDown={menuKeys}>
        {tidy(items).map((it, k) =>
          it.separator ? <hr key={k} role="separator" /> : it.swatches ? (
            <div className="swatches" key={k} role="group" aria-label="Couleur">
              {it.swatches.colors.map((c, i) => (
                <button key={c} type="button" role="menuitemradio" aria-checked={it.swatches!.current === i}
                  aria-label={it.swatches!.names?.[i] ?? `Couleur ${i + 1}`} style={{ '--swatch': c } as CSSProperties}
                  onClick={() => { it.swatches!.onPick(i); onClose(); }} />
              ))}
            </div>
          ) : (
            <button key={k} type="button" role="menuitem" className={it.danger ? 'danger' : ''}
              onClick={() => { it.onClick?.(); onClose(); }}>
              <span className="menu-ico">{it.icon && <Icon name={it.icon} size={14} />}</span>
              {it.label}
            </button>
          ),
        )}
      </div>
    </Floating>
  );
}

export interface SelectOption {
  value: string;
  label: string;
  /** Shown after the label, quieter ("Ch 3 — Réal": who has it, or the strip's name). */
  detail?: string;
  disabled?: boolean;
}

/**
 * Every drop-down list of the app: the same button, and the same panel as the menus (never the
 * system's own list), with a check on the current choice. Keyboard: ↑ ↓ Home End, Enter, Escape.
 */
export function Select({ value, options, onChange, label, className = '', autoFocus }: {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  label: string;
  /** Sizes: "boxed wide", "boxed wider"…; without "boxed", a quiet inline list. */
  className?: string;
  autoFocus?: boolean;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState<DOMRect | null>(null);
  const current = options.find((o) => o.value === value);
  return (
    <>
      <button type="button" ref={button} className={`select ${className}`} aria-label={label} aria-haspopup="listbox"
        aria-expanded={!!open} autoFocus={autoFocus} onPointerDown={(e) => e.stopPropagation()}
        onClick={() => setOpen(open ? null : button.current!.getBoundingClientRect())}
        onKeyDown={(e) => {
          if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(e.key)) {
            e.preventDefault();
            setOpen(button.current!.getBoundingClientRect());
          }
        }}>
        <span className="select-text">{current ? optionText(current) : ''}</span>
        <Icon name="updown" size={12} stroke={2} />
      </button>
      {open && <SelectList anchor={open} options={options} value={value} label={label} onClose={() => setOpen(null)}
        onPick={(v) => { setOpen(null); if (v !== value) onChange(v); }} />}
    </>
  );
}

function optionText(o: SelectOption) {
  return o.detail ? `${o.label} — ${o.detail}` : o.label;
}

function SelectList({ anchor, options, value, label, onPick, onClose }: {
  anchor: DOMRect;
  options: SelectOption[];
  value: string;
  label: string;
  onPick: (value: string) => void;
  onClose: () => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const ids = useId();
  /** The next choosable option from `from` in direction `step`, or `from` if there is none. */
  const move = (from: number, step: number) => {
    for (let k = from + step; k >= 0 && k < options.length; k += step) if (!options[k]!.disabled) return k;
    return from;
  };
  const [active, setActive] = useState(() => {
    const k = options.findIndex((o) => o.value === value && !o.disabled);
    return k >= 0 ? k : move(-1, 1);
  });
  const current = options[active] && !options[active]!.disabled ? options[active] : undefined;
  useLayoutEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-k="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  return (
    <Floating className="menu listbox" role="presentation" onClose={onClose} at={anchor} place={(r) => placeUnder(anchor, r, 'left')}
      focus='[role="listbox"]'>
      <div ref={list} role="listbox" aria-label={label} tabIndex={-1} className="listbox-items" style={{ minWidth: anchor.width }}
        aria-activedescendant={current ? `${ids}-${active}` : undefined}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setActive(move(active, 1));
          else if (e.key === 'ArrowUp') setActive(move(active, -1));
          else if (e.key === 'Home') setActive(move(-1, 1));
          else if (e.key === 'End') setActive(move(options.length, -1));
          else if (e.key === 'Enter' || e.key === ' ') { if (current) onPick(current.value); }
          else if (e.key === 'Tab') onClose();
          else return;
          e.preventDefault();
        }}>
        {options.map((o, k) => (
          <button key={o.value} id={`${ids}-${k}`} data-k={k} type="button" role="option" tabIndex={-1}
            aria-selected={o.value === value} disabled={o.disabled}
            className={k === active ? 'active' : ''} onPointerEnter={() => !o.disabled && setActive(k)}
            onClick={() => onPick(o.value)}>
            <span className="menu-ico">{o.value === value && <Icon name="check" size={13} stroke={2.2} />}</span>
            <span className="opt-label">{o.label}</span>
            {o.detail && <span className="opt-detail">{o.detail}</span>}
          </button>
        ))}
      </div>
    </Floating>
  );
}

/** A floating panel at a point (right click), kept inside the window, closed by Escape or a click outside. */
export function Popover({ x, y, onClose, children, label }: { x: number; y: number; onClose: () => void; children: ReactNode; label: string }) {
  // Focus starts on its first control, so the keyboard can use it at once.
  return (
    <Floating className="menu popover" role="dialog" label={label} onClose={onClose} at={`${x},${y}`} focus={FOCUSABLE}
      place={(r) => ({
        left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
        top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
      })}>
      {children}
    </Floating>
  );
}

// ───────────── forms ─────────────

/** A panel of settings rows that also submits with Enter: the form of every sheet. */
export function FormGroup({ onSubmit, children }: { onSubmit: () => void; children: ReactNode }) {
  return (
    <form className="group" onSubmit={(e) => { e.preventDefault(); onSubmit(); }}>
      {children}
      <button type="submit" hidden />
    </form>
  );
}

/** The name row of a sheet (a person, a group): label on the left, the field in the right-hand column. */
export function NameRow({ value, onChange, placeholder, label = 'Nom', optional, autoFocus, ariaLabel = 'Nom' }: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  label?: string;
  optional?: boolean;
  autoFocus?: boolean;
  ariaLabel?: string;
}) {
  return (
    <div className="row">
      <span className="grow">{label}{optional && <> <span className="hint">(facultatif)</span></>}</span>
      <input className="field wide" autoFocus={autoFocus} value={value} maxLength={NAME_MAX} placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)} aria-label={ariaLabel} />
    </div>
  );
}

/**
 * A settings row: its label (and a hint under it) on the left, its control on the right. Every
 * settings panel (Options, the launcher) is made of these.
 */
export function SettingRow({ label, hint, icon, children, className }: {
  label: ReactNode;
  hint?: ReactNode;
  /** A small icon before the label (the launcher's rows). */
  icon?: IconName;
  children?: ReactNode;
  className?: string;
}) {
  return (
    <div className={`row${className ? ` ${className}` : ''}`}>
      {icon && <span className="ico"><Icon name={icon} size={15} /></span>}
      {hint ? (
        <div className="stack grow">
          <span>{label}</span>
          <span className="hint">{hint}</span>
        </div>
      ) : (
        <span className="grow">{label}</span>
      )}
      {children}
    </div>
  );
}

/** A setting that is on or off: the label also names the switch for screen readers. */
export function ToggleRow({ label, hint, on, onChange, disabled, className }: {
  label: string;
  hint?: ReactNode;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <SettingRow label={label} hint={hint} className={className}>
      <Toggle label={label} on={on} disabled={disabled} onChange={onChange} />
    </SettingRow>
  );
}

/** The quiet chevron at the end of a row that leads somewhere. */
export function RowChevron() {
  return <Icon name="chevron" size={13} style={{ color: 'var(--tertiary)', flex: 'none' }} />;
}

/**
 * Every search field of the app (the console's strips, the people to pick oneself in): a magnifier,
 * and Escape empties it before it closes anything.
 */
export function SearchField({ value, onChange, label, autoFocus }: {
  value: string;
  onChange: (v: string) => void;
  label: string;
  autoFocus?: boolean;
}) {
  return (
    <div className="search" role="search">
      <Icon name="search" size={13} />
      <input className="field" autoFocus={autoFocus} placeholder={label} value={value} aria-label={label} maxLength={80}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'Escape' || !value) return;
          e.stopPropagation();
          onChange('');
        }} />
    </div>
  );
}

// ───────────── confirmations ─────────────

export interface Confirmation {
  title: string;
  text: ReactNode;
  /** The words of the button that does it ("Supprimer", "Charger"). */
  confirm: string;
  /** Something that cannot be undone: a red button, and the keyboard starts on « Annuler ». */
  danger?: boolean;
  onConfirm: () => void;
}

/** The one "are you sure?" of the app, as a macOS alert. */
export function ConfirmSheet({ title, text, confirm, danger, onConfirm, onClose }: Confirmation & { onClose: () => void }) {
  return (
    <Sheet title={title} narrow onClose={onClose} footer={
      <>
        <button type="button" className="btn" autoFocus={danger} onClick={onClose}>Annuler</button>
        <button type="button" className={`btn ${danger ? 'danger' : 'primary'}`} autoFocus={!danger}
          onClick={() => { onClose(); onConfirm(); }}>{confirm}</button>
      </>
    }>
      {typeof text === 'string' ? <p className="message">{text}</p> : text}
    </Sheet>
  );
}

/**
 * Asking before doing something that cannot be undone, from anywhere (a menu item, a button):
 * `ask(confirmation)` opens the sheet, `sheet` is where it is drawn.
 */
export function useConfirm(): { ask: (c: Confirmation) => void; sheet: ReactNode } {
  const [pending, setPending] = useState<Confirmation | null>(null);
  return {
    ask: setPending,
    sheet: pending && <ConfirmSheet {...pending} onClose={() => setPending(null)} />,
  };
}

// ───────────── text, notices, toasts ─────────────

/**
 * Text that turns into a field on double click (a person's name). The field may also be opened from
 * outside (a « Renommer » menu item) through `editing`.
 */
export function EditableText({ value, onCommit, disabled, className, editing: asked, onEditingChange }: {
  value: string;
  onCommit: (v: string) => void;
  disabled?: boolean;
  className?: string;
  editing?: boolean;
  onEditingChange?: (editing: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const editing = asked ?? own;
  const setEditing = (v: boolean) => {
    setOwn(v);
    onEditingChange?.(v);
  };
  const [text, setText] = useState(value);
  useEffect(() => {
    if (editing) setText(value);
  }, [editing]);
  if (editing) {
    return (
      <input
        className={`field inline ${className ?? ''}`}
        autoFocus
        aria-label="Nom"
        value={text}
        maxLength={NAME_MAX}
        onChange={(e) => setText(e.target.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={() => {
          setEditing(false);
          if (text.trim() && text !== value) onCommit(text.trim());
        }}
        onKeyDown={(e) => {
          e.stopPropagation(); // typing a space must not reach the row (and start a drag)
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            setText(value);
            setEditing(false);
          }
        }}
      />
    );
  }
  return (
    <span className={className} onDoubleClick={(e) => { if (!disabled) { e.stopPropagation(); setEditing(true); } }}
      title={disabled ? undefined : 'Double-cliquez pour renommer'}>
      {value}
    </span>
  );
}

/**
 * Notices (connection lost, console state, update) float at the top over the page: they never push
 * the layout when they come and go.
 */
export function Notices({ children }: { children: ReactNode }) {
  return <div className="notices">{children}</div>;
}

/** The red notice when the WingSpeak server cannot be reached. */
export function ServerLost({ text }: { text: string }) {
  return <div className="banner red" role="alert"><span className="dot red pulse" /><span className="text">{text}</span></div>;
}

/** The whole page while waiting for the server: the logo, and words only if it takes a while. */
export function Connecting({ text, size = 48 }: { text: string; size?: number }) {
  const slow = useLasting(true, 800);
  return (
    <div className="connecting">
      <img src="/icon.svg" width={size} height={size} alt="" />
      <div style={{ visibility: slow ? 'visible' : 'hidden' }}>{text}</div>
    </div>
  );
}

/** The short messages at the bottom; errors are announced at once. */
export function Toasts() {
  const toasts = useSnap((s) => s.toasts);
  // The region is always in the page, so screen readers announce what comes into it.
  return (
    <div className="toasts" aria-live="polite" aria-relevant="additions">
      {toasts.map((t) => (
        <div key={t.id} className="toast" role={t.kind === 'error' ? 'alert' : undefined}>
          <span className={`dot ${t.kind === 'error' ? 'red' : 'green'}`} />
          {t.text}
        </div>
      ))}
    </div>
  );
}

/** True once `flag` has stayed true for `ms`: a page load or a quick reconnection shows nothing. */
export function useLasting(flag: boolean, ms = 1500): boolean {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!flag) {
      setLasting(false);
      return;
    }
    const t = setTimeout(() => setLasting(true), ms);
    return () => clearTimeout(t);
  }, [flag, ms]);
  return flag && lasting;
}
