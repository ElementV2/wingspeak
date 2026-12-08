import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { MIN_DB, type ConsoleInfo } from '../../shared/types.ts';

// ───────────── icons (SF Symbols–like strokes) ─────────────

const paths = {
  mic: 'M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z M19 10v2a7 7 0 0 1-14 0v-2 M12 19v3',
  micOff: 'M2 2l20 20 M18.89 13.23A7.12 7.12 0 0 0 19 12v-2 M5 10v2a7 7 0 0 0 12 5 M15 9.34V5a3 3 0 0 0-5.68-1.33 M9 9v3a3 3 0 0 0 5.12 2.12 M12 19v3',
  ear: 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 18 0v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3',
  earOff: 'M3 14h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a9 9 0 0 1 15.36-6.36 M21 12v7a2 2 0 0 1-2 2h-1a2 2 0 0 1-2-2v-3a2 2 0 0 1 2-2h3 M2 2l20 20',
  speaker: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z',
  speakerX: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z M15.5 9.5l5 5 M20.5 9.5l-5 5',
  speakerWave: 'M4 9.5h3.5L12 5.5v13l-4.5-4H4z M15.5 9a4.2 4.2 0 0 1 0 6 M18 6.5a7.8 7.8 0 0 1 0 11',
  gear: 'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0Z',
  plus: 'M12 5v14 M5 12h14',
  more: 'M6 12h.01 M12 12h.01 M18 12h.01',
  chevron: 'M9 6l6 6-6 6',
  search: 'M10.5 4a6.5 6.5 0 1 1 0 13 6.5 6.5 0 0 1 0-13Z M15.5 15.5 20 20',
  trash: 'M5 7h14 M10 7V5h4v2 M7 7l1 12h8l1-12',
  wand: 'M5 19 15 9 M14 5l1 2 2 1-2 1-1 2-1-2-2-1 2-1z M18.5 12.5l.5 1 1 .5-1 .5-.5 1-.5-1-1-.5 1-.5z',
  copy: 'M9 9h10v10H9z M5 15V5h10',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1 M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  person: 'M12 4a4 4 0 1 1 0 8 4 4 0 0 1 0-8Z M4.5 20a7.5 7.5 0 0 1 15 0',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3 M5.5 11h13v9h-13z',
  download: 'M12 4v11 M7.5 10.5 12 15l4.5-4.5 M5 19h14',
  grip: 'M9 7h.01 M15 7h.01 M9 12h.01 M15 12h.01 M9 17h.01 M15 17h.01',
  house: 'M4 11.5 12 5l8 6.5 M6.5 10v9h11v-9 M10 19v-5h4v5',
  sliders: 'M7 4v16 M17 4v16 M12 4v16 M5 15h4 M10 8h4 M15 13h4',
  bookmark: 'M7 4h10v16l-5-4-5 4z',
  list: 'M9 7h11 M9 12h11 M9 17h11 M4.5 7h.01 M4.5 12h.01 M4.5 17h.01',
  globe: 'M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18Z M3 12h18 M12 3c2.5 2.6 3.7 5.6 3.7 9s-1.2 6.4-3.7 9 M12 3c-2.5 2.6-3.7 5.6-3.7 9s1.2 6.4 3.7 9',
} as const;

export type IconName = keyof typeof paths;

export function Icon({ name, size = 16, stroke = 1.8, style }: { name: IconName; size?: number; stroke?: number; style?: CSSProperties }) {
  const dots = name === 'more' || name === 'grip';
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={dots ? 3.2 : stroke}
      strokeLinecap="round" strokeLinejoin="round" style={style} aria-hidden>
      <path d={paths[name]} />
    </svg>
  );
}

// ───────────── formatting ─────────────

const nf1 = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
export function fmtDb(db: number | null | undefined): string {
  if (db === null || db === undefined) return '—';
  if (db <= -90) return '−∞ dB';
  const v = nf1.format(Math.abs(db) < 0.05 ? 0 : db).replace('-', '−');
  return `${db > 0.05 ? '+' : ''}${v} dB`;
}

export const fmtDateTime = new Intl.DateTimeFormat('fr-FR', { dateStyle: 'short', timeStyle: 'short' });
export const fmtClock = new Intl.DateTimeFormat('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** The console's model as shown everywhere, even before it answered. */
export function consoleModel(info: ConsoleInfo): string {
  return info.model || (info.kind === 'wing' ? 'WING' : info.kind === 'x32' ? 'X32 / M32' : 'Simulateur');
}

/** The console's state as shown everywhere: a coloured dot and a word. */
export function consoleStatus(info: ConsoleInfo): { dot: string; text: string } {
  switch (info.status) {
    case 'online':
      return info.ready ? { dot: 'green', text: 'En ligne' } : { dot: 'yellow pulse', text: 'Lecture de la console…' };
    case 'connecting':
      return { dot: 'yellow pulse', text: 'Connexion…' };
    case 'lost':
      return { dot: 'red pulse', text: 'Injoignable' };
    default:
      return { dot: 'gray', text: info.error ?? 'Non connectée' };
  }
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  const a = parts[0]![0] ?? '';
  const b = parts.length > 1 ? parts[parts.length - 1]![0] ?? '' : parts[0]![1] ?? '';
  return (a + b).toUpperCase();
}

// ───────────── controls ─────────────

export function Toggle({ on, onChange, disabled, label }: { on: boolean; onChange: (v: boolean) => void; disabled?: boolean; label: string }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} disabled={disabled}
      className={`toggle${on ? ' on' : ''}`} onClick={() => onChange(!on)} />
  );
}

/**
 * The FluxOMT slider. The value lives here while dragging and goes out at most every 40 ms,
 * then once more on release, so a fader drag stays smooth without flooding the console.
 */
export function Slider({ value, min, max, onChange, disabled, label, curve = 'linear', format }: {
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
  const shown = local ?? value;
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
    const t = (v - min) / (max - min);
    return Math.pow(t, 2.2);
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
  const at = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    return snap(fromPos((clientX - r.left) / r.width));
  };
  const emit = (v: number, final: boolean) => {
    const now = performance.now();
    if (final || now - last.current > 40) {
      last.current = now;
      onChange(v, final);
    }
  };
  /** The value under the pointer: shown at once, sent live (throttled), and for good on release. */
  const follow = (clientX: number, final: boolean) => {
    const v = at(clientX);
    setLocal(v);
    emit(v, final);
  };
  const pos = Math.max(0, Math.min(1, toPos(shown))) * 100;
  return (
    <div
      ref={ref}
      className={`slider${disabled ? ' disabled' : ''}`}
      role="slider"
      tabIndex={disabled ? -1 : 0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(shown * 10) / 10}
      aria-valuetext={format ? format(shown) : String(shown)}
      onPointerDown={(e) => {
        if (disabled || e.button !== 0) return;
        e.stopPropagation();
        (e.target as Element).setPointerCapture?.(e.pointerId);
        dragging.current = true;
        follow(e.clientX, false);
      }}
      onPointerMove={(e) => dragging.current && follow(e.clientX, false)}
      onPointerUp={(e) => {
        if (!dragging.current) return;
        dragging.current = false;
        follow(e.clientX, true);
      }}
      onPointerCancel={() => {
        dragging.current = false;
        setLocal(null);
      }}
      onDoubleClick={() => !disabled && onChange(0, true)}
      onKeyDown={(e) => {
        if (disabled) return;
        const step = e.shiftKey ? 6 : 1;
        if (e.key === 'ArrowRight' || e.key === 'ArrowUp') onChange(Math.min(max, shown + step), true);
        else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') onChange(Math.max(min, shown - step), true);
        else return;
        e.preventDefault();
      }}
    >
      <div className="track" />
      <div className="fill" style={{ width: `${pos}%` }} />
      <div className="knob" style={{ left: `${pos}%` }} />
    </div>
  );
}

export function Mute({ on, onClick, label, big, icon = 'speaker', disabled }: {
  on: boolean;
  onClick: () => void;
  label: string;
  big?: boolean;
  icon?: 'speaker' | 'mic';
  disabled?: boolean;
}) {
  const name: IconName = icon === 'mic' ? (on ? 'micOff' : 'mic') : on ? 'speakerX' : 'speakerWave';
  return (
    <button type="button" className={`mute${on ? ' on' : ''}${big ? ' big' : ''}`} aria-pressed={on} aria-label={label}
      title={label} onClick={onClick} disabled={disabled} onPointerDown={(e) => e.stopPropagation()}>
      <Icon name={name} size={big ? 20 : 15} stroke={2} />
    </button>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label, small }: {
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
  label: string;
  small?: boolean;
}) {
  return (
    <div className={`segmented${small ? ' small' : ''}`} role="radiogroup" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" role="radio" aria-checked={v === value} className={v === value ? 'on' : ''} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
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
  useDismiss(onClose);
  return createPortal(
    <div className="scrim" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`sheet${narrow ? ' narrow' : ''}${medium ? ' medium' : ''}${fixed ? ' fixed' : ''}`} role="dialog" aria-modal aria-label={title}>
        <div className="sheet-head">
          <div>{title}</div>
          {head}
        </div>
        <div className="sheet-body">{children}</div>
        {footer && <div className="sheet-foot">{footer}</div>}
      </div>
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
  swatches?: { colors: string[]; onPick: (i: number) => void };
}

/** A small macOS-style menu under an element (above it when there is no room below). */
export function Menu({ anchor, items, onClose }: { anchor: DOMRect; items: MenuItem[]; onClose: () => void }) {
  return (
    <Floating className="menu" role="menu" onClose={onClose} at={anchor}
      place={(r) => {
        const left = Math.max(8, Math.min(anchor.right - r.width, window.innerWidth - r.width - 8));
        const below = anchor.bottom + 4;
        return { left, top: below + r.height > window.innerHeight - 8 ? Math.max(8, anchor.top - r.height - 4) : below };
      }}>
      {items.map((it, k) =>
        it.separator ? <hr key={k} /> : it.swatches ? (
          <div className="swatches" key={k}>
            {it.swatches.colors.map((c, i) => (
              <button key={c} type="button" aria-label={`Couleur ${i + 1}`} style={{ background: c }}
                onClick={() => { it.swatches!.onPick(i); onClose(); }} />
            ))}
          </div>
        ) : (
          <button key={k} type="button" role="menuitem" className={it.danger ? 'danger' : ''}
            onClick={() => { it.onClick?.(); onClose(); }}>
            {it.icon && <Icon name={it.icon} size={14} />}
            {it.label}
          </button>
        ),
      )}
    </Floating>
  );
}

/** Escape closes; with a panel, so does a press anywhere outside it. */
function useDismiss(onClose: () => void, panel?: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    const down = (e: PointerEvent) => panel && !panel.current?.contains(e.target as Node) && onClose();
    window.addEventListener('keydown', key);
    window.addEventListener('pointerdown', down, true);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('pointerdown', down, true);
    };
  }, [onClose, panel]);
}

/**
 * A panel over the page (menus, popovers): placed from its measured size before it is painted,
 * so it always fits in the window; closed by Escape or a click outside.
 */
function Floating({ at, place, onClose, className, role, label, children }: {
  /** What it is attached to: it is placed again when this changes. */
  at: unknown;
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
  useDismiss(onClose, ref);
  return createPortal(
    <div className={className} ref={ref} role={role} aria-label={label} style={pos ?? { left: 0, top: 0, visibility: 'hidden' }}>
      {children}
    </div>,
    document.body,
  );
}

/**
 * Notices (connection lost, console state, update) float at the top over the page: they never push
 * the layout when they come and go.
 */
export function Notices({ children }: { children: ReactNode }) {
  return <div className="notices">{children}</div>;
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

/** Text that turns into a field on double click (room and person names). */
export function EditableText({ value, onCommit, disabled, className }: {
  value: string;
  onCommit: (v: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(value);
  if (editing) {
    return (
      <input
        className={`field ${className ?? ''}`}
        autoFocus
        value={text}
        maxLength={40}
        onChange={(e) => setText(e.target.value)}
        onPointerDown={(e) => e.stopPropagation()}
        onBlur={() => {
          setEditing(false);
          if (text.trim() && text !== value) onCommit(text.trim());
        }}
        onKeyDown={(e) => {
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
    <span className={className} onDoubleClick={(e) => { if (!disabled) { e.stopPropagation(); setText(value); setEditing(true); } }}
      title={disabled ? undefined : 'Double-cliquez pour renommer'}>
      {value}
    </span>
  );
}

/** A floating panel at a point (right click), kept inside the window, closed by Escape or a click outside. */
export function Popover({ x, y, onClose, children, label }: { x: number; y: number; onClose: () => void; children: ReactNode; label: string }) {
  return (
    <Floating className="menu popover" role="dialog" label={label} onClose={onClose} at={`${x},${y}`}
      place={(r) => ({
        left: Math.max(8, Math.min(x, window.innerWidth - r.width - 8)),
        top: Math.max(8, Math.min(y, window.innerHeight - r.height - 8)),
      })}>
      {children}
    </Floating>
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
