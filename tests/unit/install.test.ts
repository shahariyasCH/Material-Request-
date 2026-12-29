import test from "node:test";
import assert from "node:assert/strict";
import { INSTALL_SCRIPT, installKind } from "../../lib/install";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
const WIN = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const DROID = "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
const PHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1";

test("install steps match the device", () => {
  assert.equal(installKind(PHONE, 5), "ios");
  assert.equal(installKind(PHONE.replace("Version/18.0", "CriOS/143.0"), 5), "ios");
  assert.equal(installKind(MAC, 5), "ios"); // an iPad calls itself a Mac
  assert.equal(installKind(MAC, 0), "mac-safari");
  assert.equal(installKind(DROID, 5), "android");
  assert.equal(installKind(DROID.replace("Chrome/", "SamsungBrowser/27.0 Chrome/"), 5), "android");
  assert.equal(installKind(DROID.replace("; K)", "; K; wv)"), 5), "inapp");
  assert.equal(installKind(PHONE + " [FBAN/FBIOS]", 5), "inapp");
  const TAB = WIN.replace("Windows NT 10.0; Win64; x64", "X11; Linux x86_64");
  assert.equal(installKind(TAB, 5), "android"); // a big Android tablet asks for the desktop site
  assert.equal(installKind(TAB, 0), "chrome");
  assert.equal(installKind(WIN, 0), "chrome");
  assert.equal(installKind(WIN, 10), "chrome"); // a Windows laptop with a touch screen
  assert.equal(installKind(WIN + " Edg/143.0.0.0"), "edge");
  assert.equal(installKind("Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:140.0) Gecko/20100101 Firefox/140.0"), "other");
});

test("the install offer is kept until a button uses it", () => {
  const on: Record<string, (e: unknown) => void> = {}; const store = new Map<string, string>(); let told = 0, stopped = 0;
  const window: Record<string, unknown> = { addEventListener: (n: string, f: (e: unknown) => void) => { on[n] = f; }, dispatchEvent: () => { told++; } };
  const localStorage = { setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) };
  new Function("window", "localStorage", "Event", INSTALL_SCRIPT)(window, localStorage, class {});
  const offer = { preventDefault: () => { stopped++; } };
  on.beforeinstallprompt(offer);
  assert.equal(window.__mrInstall, offer);
  on.appinstalled({});
  assert.equal(window.__mrInstall, null);
  assert.equal(store.get("mr-installed"), "1");
  on.beforeinstallprompt(offer); // removed from the device, so the browser offers it again
  assert.equal(store.has("mr-installed"), false);
  assert.deepEqual([told, stopped], [3, 2]);
});
