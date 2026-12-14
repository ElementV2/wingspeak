// The few Win32 calls WingSpeak needs: a title bar that matches the page (FluxOMT's colours), the
// app icon, centring, bringing an existing window back to the front, the single-instance lock,
// watching the server's process, and a message box for errors no window can show.
import { dlopen, FFIType, JSCallback, ptr, type Pointer } from 'bun:ffi';
import { spawnSync } from 'node:child_process';

const wide = (s: string) => Buffer.from(s + '\0', 'utf16le');

let user32: ReturnType<typeof openUser32> | null = null;
let dwm: ReturnType<typeof openDwm> | null = null;

function openUser32() {
  return dlopen('user32.dll', {
    LoadImageW: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    SendMessageW: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.ptr], returns: FFIType.i64 },
    FindWindowW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.ptr },
    ShowWindow: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    SetForegroundWindow: { args: [FFIType.ptr], returns: FFIType.i32 },
    IsIconic: { args: [FFIType.ptr], returns: FFIType.i32 },
    GetWindowRect: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    SetWindowPos: { args: [FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.i32, FFIType.u32], returns: FFIType.i32 },
    MonitorFromWindow: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.ptr },
    GetMonitorInfoW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    SetWindowLongPtrW: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
    CallWindowProcW: { args: [FFIType.ptr, FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i64 },
    RegisterWindowMessageW: { args: [FFIType.ptr], returns: FFIType.u32 },
    CreatePopupMenu: { args: [], returns: FFIType.ptr },
    AppendMenuW: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.ptr], returns: FFIType.i32 },
    SetMenuDefaultItem: { args: [FFIType.ptr, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
    TrackPopupMenuEx: { args: [FFIType.ptr, FFIType.u32, FFIType.i32, FFIType.i32, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
    DestroyMenu: { args: [FFIType.ptr], returns: FFIType.i32 },
    PostMessageW: { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i32 },
    GetCursorPos: { args: [FFIType.ptr], returns: FFIType.i32 },
    GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
    MessageBoxW: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
    SetTimer: { args: [FFIType.ptr, FFIType.u64, FFIType.u32, FFIType.ptr], returns: FFIType.u64 },
    KillTimer: { args: [FFIType.ptr, FFIType.u64], returns: FFIType.i32 },
  });
}

let kernel32: ReturnType<typeof openKernel32> | null = null;
function openKernel32() {
  return dlopen('kernel32.dll', {
    CreateMutexW: { args: [FFIType.ptr, FFIType.i32, FFIType.ptr], returns: FFIType.ptr },
    ReleaseMutex: { args: [FFIType.ptr], returns: FFIType.i32 },
    OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
    WaitForSingleObject: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
    CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    SetThreadExecutionState: { args: [FFIType.u32], returns: FFIType.u32 },
  });
}
function k32() {
  return (kernel32 ??= openKernel32()).symbols;
}

function openDwm() {
  return dlopen('dwmapi.dll', {
    DwmSetWindowAttribute: { args: [FFIType.ptr, FFIType.u32, FFIType.ptr, FFIType.u32], returns: FFIType.i32 },
  });
}

function u32lib() {
  return (user32 ??= openUser32()).symbols;
}

/** Windows' "app mode" setting (Paramètres › Personnalisation › Couleurs). */
export function systemIsDark(): boolean {
  try {
    const out = spawnSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize', '/v', 'AppsUseLightTheme'], { encoding: 'utf8', windowsHide: true }).stdout;
    return !/AppsUseLightTheme\s+REG_DWORD\s+0x1\b/.test(out);
  } catch {
    return true;
  }
}

function dwmSet(hwnd: Pointer, attr: number, value: number) {
  const v = new Uint32Array([value]);
  (dwm ??= openDwm()).symbols.DwmSetWindowAttribute(hwnd, attr, ptr(v), 4);
}

/** Title bar in the page's own colour, so window and content read as one surface. */
export function styleWindow(hwnd: Pointer, dark: boolean) {
  try {
    dwmSet(hwnd, 20, dark ? 1 : 0); // DWMWA_USE_IMMERSIVE_DARK_MODE
    dwmSet(hwnd, 33, 2); // DWMWA_WINDOW_CORNER_PREFERENCE: round
    dwmSet(hwnd, 35, dark ? 0x1e1e1e : 0xececec); // DWMWA_CAPTION_COLOR (0x00BBGGRR)
    dwmSet(hwnd, 36, dark ? 0xd9d9d9 : 0x262626); // DWMWA_TEXT_COLOR
    dwmSet(hwnd, 34, dark ? 0x404040 : 0xbebebe); // DWMWA_BORDER_COLOR
  } catch {
    /* Windows 10 without these attributes: default title bar */
  }
}

export function setIcon(hwnd: Pointer, icoPath: string) {
  try {
    const u = u32lib();
    const path = wide(icoPath);
    const LR_LOADFROMFILE = 0x10;
    const big = u.LoadImageW(null, ptr(path), 1, 32, 32, LR_LOADFROMFILE);
    const small = u.LoadImageW(null, ptr(path), 1, 16, 16, LR_LOADFROMFILE);
    if (big) u.SendMessageW(hwnd, 0x80, 1n, big); // WM_SETICON, ICON_BIG
    if (small) u.SendMessageW(hwnd, 0x80, 0n, small); // ICON_SMALL
  } catch {
    /* keep the default icon */
  }
}

/** Centres the window on the monitor it is on (work area, so the taskbar is not covered). */
export function centerWindow(hwnd: Pointer) {
  try {
    const u = u32lib();
    const rect = new Int32Array(4);
    u.GetWindowRect(hwnd, ptr(rect));
    const w = rect[2]! - rect[0]!;
    const h = rect[3]! - rect[1]!;
    const mon = u.MonitorFromWindow(hwnd, 2); // MONITOR_DEFAULTTONEAREST
    const info = new Int32Array(10);
    info[0] = 40; // cbSize
    u.GetMonitorInfoW(mon, ptr(info));
    const [l, t, r, b] = [info[5]!, info[6]!, info[7]!, info[8]!]; // rcWork
    const x = Math.round(l + (r - l - w) / 2);
    const y = Math.round(t + Math.max(0, (b - t - h) / 2));
    u.SetWindowPos(hwnd, null, x, y, 0, 0, 0x0001 | 0x0004 | 0x0010); // NOSIZE | NOZORDER | NOACTIVATE
  } catch {
    /* leave it where Windows put it */
  }
}

/** Brings the launcher window back (restored and in front) if it exists. */
export function focusWindow(title: string): boolean {
  try {
    const hwnd = u32lib().FindWindowW(null, ptr(wide(title)));
    if (!hwnd) return false;
    showWindow(hwnd as Pointer, true); // it may be hidden in the notification area, or minimised
    return true;
  } catch {
    return false;
  }
}

// ───────────── launcher window: window procedure, notification area, menu ─────────────


let shell: ReturnType<typeof openShell> | null = null;
function openShell() {
  return dlopen('shell32.dll', {
    Shell_NotifyIconW: { args: [FFIType.u32, FFIType.ptr], returns: FFIType.i32 },
  });
}

export const WM_CLOSE = 0x0010;
export const WM_SYSCOMMAND = 0x0112;
export const SC_MINIMIZE = 0xf020;
export const WM_TRAY = 0x8004; // WM_APP + 4, as FluxOMT

/**
 * Replaces the window procedure: `handler` sees every message first and returns a result to
 * swallow it, or null to let the original procedure (webview's) handle it.
 */
export function subclassWindow(hwnd: Pointer, handler: (msg: number, wp: bigint, lp: bigint) => bigint | null): JSCallback {
  const u = u32lib();
  let previous: Pointer | null = null;
  const cb = new JSCallback(
    (h: Pointer, msg: number, wp: bigint, lp: bigint): bigint => {
      try {
        const r = handler(msg, wp, lp);
        if (r !== null) return r;
      } catch {
        /* fall through to the default handling */
      }
      return BigInt(u.CallWindowProcW(previous, h, msg, wp, lp));
    },
    { args: [FFIType.ptr, FFIType.u32, FFIType.u64, FFIType.i64], returns: FFIType.i64 },
  );
  previous = u.SetWindowLongPtrW(hwnd, -4 /* GWLP_WNDPROC */, cb.ptr) as Pointer;
  return cb; // keep it referenced for as long as the window lives
}

export function registerMessage(name: string): number {
  return u32lib().RegisterWindowMessageW(ptr(wide(name)));
}

export function showWindow(hwnd: Pointer, visible: boolean) {
  const u = u32lib();
  if (!visible) {
    u.ShowWindow(hwnd, 0); // SW_HIDE
    return;
  }
  u.ShowWindow(hwnd, 5); // SW_SHOW
  u.ShowWindow(hwnd, 9); // SW_RESTORE
  u.SetForegroundWindow(hwnd);
}

/** The icon in the notification area, as FluxOMT has it. */
export class TrayIcon {
  private data = new Uint8Array(976); // NOTIFYICONDATAW, x64
  private view = new DataView(this.data.buffer);
  private icon: Pointer | null;

  constructor(private hwnd: Pointer, icoPath: string, private tip: string) {
    const u = u32lib();
    const size = u.GetSystemMetrics(49) || 16; // SM_CXSMICON
    this.icon = u.LoadImageW(null, ptr(wide(icoPath)), 1, size, size, 0x10 /* LR_LOADFROMFILE */) as Pointer | null;
  }

  private reset(flags: number) {
    this.data.fill(0);
    const v = this.view;
    v.setUint32(0, 976, true);
    v.setBigUint64(8, BigInt(this.hwnd as unknown as number), true);
    v.setUint32(16, 1, true); // uID
    v.setUint32(20, flags, true);
    v.setUint32(24, WM_TRAY, true);
    if (this.icon) v.setBigUint64(32, BigInt(this.icon as unknown as number), true);
  }

  private str(offset: number, chars: number, s: string) {
    const b = Buffer.from(s.slice(0, chars - 1), 'utf16le');
    this.data.set(b, offset);
  }

  private call(op: number) {
    return (shell ??= openShell()).symbols.Shell_NotifyIconW(op, ptr(this.data)) !== 0;
  }

  add(): boolean {
    this.reset(0x1 | 0x2 | 0x4 | 0x80); // MESSAGE | ICON | TIP | SHOWTIP
    this.str(40, 128, this.tip);
    this.call(2); // NIM_DELETE, in case one was left by a crash
    const ok = this.call(0); // NIM_ADD
    if (ok) {
      this.view.setUint32(816, 4, true); // NOTIFYICON_VERSION_4
      this.call(4); // NIM_SETVERSION
    }
    return ok;
  }

  balloon(title: string, text: string) {
    this.reset(0x10); // NIF_INFO
    this.str(304, 256, text);
    this.str(820, 64, title);
    this.view.setUint32(948, 0x1 | 0x80, true); // NIIF_INFO | NIIF_RESPECT_QUIET_TIME
    this.call(1); // NIM_MODIFY
  }

  remove() {
    this.reset(0);
    this.call(2);
  }
}

/** A popup menu at the mouse; returns the chosen id, 0 when dismissed. */
export function popupMenu(hwnd: Pointer, items: ({ id: number; text: string; default?: boolean } | null)[]): number {
  const u = u32lib();
  const menu = u.CreatePopupMenu() as Pointer;
  for (const it of items) {
    if (!it) u.AppendMenuW(menu, 0x800 /* MF_SEPARATOR */, 0n, null);
    else {
      u.AppendMenuW(menu, 0 /* MF_STRING */, BigInt(it.id), ptr(wide(it.text)));
      if (it.default) u.SetMenuDefaultItem(menu, it.id, 0);
    }
  }
  const pt = new Int32Array(2);
  u.GetCursorPos(ptr(pt));
  u.SetForegroundWindow(hwnd); // otherwise the menu does not close when clicking elsewhere
  const cmd = u.TrackPopupMenuEx(menu, 0x100 | 0x80 | 0x2 | 0x20 /* RETURNCMD | NONOTIFY | RIGHTBUTTON | BOTTOMALIGN */, pt[0]!, pt[1]!, hwnd, null);
  u.PostMessageW(hwnd, 0, 0n, 0n); // WM_NULL
  u.DestroyMenu(menu);
  return cmd;
}

/** No resizing border, no maximise box: the window keeps its size. */
// SetWindowLongPtrW again, typed for a style (a number) rather than a window procedure (a pointer).
let styles: ReturnType<typeof openStyles> | null = null;
function openStyles() {
  return dlopen('user32.dll', {
    GetWindowLongPtrW: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i64 },
    SetWindowLongPtrW: { args: [FFIType.ptr, FFIType.i32, FFIType.i64], returns: FFIType.i64 },
  });
}

export function lockWindowSize(hwnd: Pointer) {
  try {
    const lib = { ...(styles ??= openStyles()).symbols, SetWindowPos: u32lib().SetWindowPos };
    const style = BigInt(lib.GetWindowLongPtrW(hwnd, -16)); // GWL_STYLE
    const locked = style & ~(0x00010000n | 0x00040000n); // WS_MAXIMIZEBOX | WS_THICKFRAME
    lib.SetWindowLongPtrW(hwnd, -16, locked);
    lib.SetWindowPos(hwnd, null, 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0004 | 0x0010 | 0x0020); // NOSIZE NOMOVE NOZORDER NOACTIVATE FRAMECHANGED
  } catch {
    /* keep the default frame */
  }
}

export const SC_MAXIMIZE = 0xf030;

// ───────────── one instance, process watching, messages without a window ─────────────

const WAIT_OBJECT_0 = 0;
const WAIT_ABANDONED = 0x80;
const WAIT_TIMEOUT = 0x102;

/**
 * Takes the named mutex if no other process holds it. A held mutex is released by Windows when its
 * process ends, even after a crash (the next one then gets it "abandoned": ours all the same), so
 * there is never a stale lock to clean up. Ownership belongs to the calling thread, Bun's JS thread,
 * which lives as long as the process. Null: another process holds it; throws when Windows refuses.
 */
export function lockMutex(name: string): Pointer | null {
  const k = k32();
  const handle = k.CreateMutexW(null, 0, ptr(wide(name))) as Pointer | null;
  if (!handle) throw new Error(`CreateMutexW(${name}) a échoué`);
  const r = k.WaitForSingleObject(handle, 0);
  if (r === WAIT_OBJECT_0 || r === WAIT_ABANDONED) return handle;
  k.CloseHandle(handle);
  if (r === WAIT_TIMEOUT) return null;
  throw new Error(`WaitForSingleObject(${name}) : ${r}`);
}

export function unlockMutex(handle: Pointer) {
  const k = k32();
  k.ReleaseMutex(handle);
  k.CloseHandle(handle);
}

/** A handle to wait on another process's end (null if it is already gone or out of reach). */
export function openProcess(pid: number): Pointer | null {
  return k32().OpenProcess(0x00100000 /* SYNCHRONIZE */, 0, pid) as Pointer | null;
}

/** Whether the process behind a handle from openProcess has ended (never blocks). */
export function processEnded(handle: Pointer): boolean {
  return k32().WaitForSingleObject(handle, 0) === WAIT_OBJECT_0;
}

export function closeHandle(handle: Pointer) {
  k32().CloseHandle(handle);
}

export const WM_TIMER = 0x0113;

/** WM_TIMER every `ms` to the window (seen by its subclassWindow handler, even while webview runs). */
export function setTimer(hwnd: Pointer, id: number, ms: number) {
  u32lib().SetTimer(hwnd, BigInt(id), ms, null);
}

export function killTimer(hwnd: Pointer, id: number) {
  u32lib().KillTimer(hwnd, BigInt(id));
}

/**
 * A Windows message box, in front of everything, waiting for OK. The only way to tell the user
 * something when there is no console and no window (the .exe is a GUI program).
 */
let awake = false;
/**
 * Keeps Windows from going to sleep (the screen may still turn off) while a console is online: a
 * show PC asleep cuts everyone's talkback. Called from the server's main thread, which never ends.
 */
export function keepAwake(on: boolean) {
  if (on === awake || process.platform !== 'win32') return;
  awake = on;
  const ES_CONTINUOUS = 0x80000000;
  const ES_SYSTEM_REQUIRED = 0x00000001;
  try {
    k32().SetThreadExecutionState(on ? ES_CONTINUOUS | ES_SYSTEM_REQUIRED : ES_CONTINUOUS);
  } catch {
    /* not on this Windows: sleep stays as the user set it */
  }
}

export function messageBox(text: string, title: string, kind: 'error' | 'warning') {
  const icon = kind === 'error' ? 0x10 : 0x30; // MB_ICONERROR, MB_ICONWARNING
  u32lib().MessageBoxW(null, ptr(wide(text)), ptr(wide(title)), icon | 0x10000 | 0x40000); // SETFOREGROUND | TOPMOST
}
