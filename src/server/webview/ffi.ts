import { dlopen, FFIType, ptr } from "bun:ffi";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import dllPath from "./libwebview.dll" with { type: "file" };

const WEBVIEW_DLL_VERSION = "0.12.0";
import { Webview } from "./webview";

export function encodeCString(value: string) {
  return ptr(new TextEncoder().encode(value + "\0"));
}

export const instances: Webview[] = [];

/**
 * Unload the library and destroy all webview instances. Should only be run
 * once all windows are closed.
 */
export function unload() {
  for (const instance of instances) instance.destroy();
  lib.close();
}

// WingSpeak: Windows only. The DLL is embedded in WingSpeak.exe; dlopen needs a real file,
// so it is copied once next to the app's data (per version, so updates never clash).
const libFile = (() => {
  if (process.env.WEBVIEW_PATH) return process.env.WEBVIEW_PATH;
  if (!/\$bunfs|~BUN/.test(dllPath)) return dllPath; // running from sources
  const dir = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "WingSpeak");
  const out = path.join(dir, `libwebview-${WEBVIEW_DLL_VERSION}.dll`);
  if (!fs.existsSync(out)) {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(out, fs.readFileSync(dllPath));
  }
  return out;
})();

export const lib = dlopen(libFile, {
  webview_create: {
    args: [FFIType.i32, FFIType.ptr],
    returns: FFIType.ptr,
  },
  webview_destroy: {
    args: [FFIType.ptr],
    returns: FFIType.void,
  },
  webview_run: {
    args: [FFIType.ptr],
    returns: FFIType.void,
  },
  webview_terminate: {
    args: [FFIType.ptr],
    returns: FFIType.void,
  },
  webview_get_window: {
    args: [FFIType.ptr],
    returns: FFIType.ptr,
  },
  webview_set_title: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  webview_set_size: {
    args: [FFIType.ptr, FFIType.i32, FFIType.i32, FFIType.i32],
    returns: FFIType.void,
  },
  webview_navigate: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  webview_set_html: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  webview_init: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  webview_eval: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  webview_bind: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.function, FFIType.ptr],
    returns: FFIType.void,
  },
  webview_unbind: {
    args: [FFIType.ptr, FFIType.ptr],
    returns: FFIType.void,
  },
  webview_return: {
    args: [FFIType.ptr, FFIType.ptr, FFIType.i32, FFIType.ptr],
    returns: FFIType.void,
  },
});
