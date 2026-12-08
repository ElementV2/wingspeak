// The few Win32 calls the launcher window needs: a title bar that matches the page (FluxOMT's
// colours), the app icon, centring, and bringing an existing window back to the front.
import { dlopen, FFIType, ptr, type Pointer } from 'bun:ffi';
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
  });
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
    const u = u32lib();
    const hwnd = u.FindWindowW(null, ptr(wide(title)));
    if (!hwnd) return false;
    if (u.IsIconic(hwnd)) u.ShowWindow(hwnd, 9); // SW_RESTORE
    u.SetForegroundWindow(hwnd);
    return true;
  } catch {
    return false;
  }
}
