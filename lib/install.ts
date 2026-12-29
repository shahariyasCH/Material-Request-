/** Installing the app: which steps to show on which device, and catching the browser's own "install" offer. */

export type InstallKind = "ios" | "android" | "inapp" | "chrome" | "edge" | "mac-safari" | "other";

/** iPads say "Macintosh" in their browser name; only the touch screen gives them away. */
export const isIosDevice = (ua: string, touchPoints = 0) => /iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && touchPoints > 1);

/** Which set of steps fits this browser, for when it does not offer its own install box. */
export function installKind(ua: string, touchPoints = 0): InstallKind {
  // A page opened inside another app (Facebook, Instagram, an Android web view) can never be installed from there.
  if (/fban|fbav|instagram|\bline\/|; wv\)/i.test(ua)) return "inapp";
  if (isIosDevice(ua, touchPoints)) return "ios";
  // Big Android tablets (and phones asking for the "Desktop site") call themselves a Linux computer.
  if (/android/i.test(ua) || (/x11; linux/i.test(ua) && touchPoints > 1)) return "android";
  if (/edg\//i.test(ua)) return "edge";
  if (/firefox|opr\//i.test(ua)) return "other";
  if (/chrome|chromium/i.test(ua)) return "chrome";
  if (/macintosh/i.test(ua) && /safari/i.test(ua)) return "mac-safari";
  return "other";
}

/**
 * Runs before anything else on every page. The browser makes its install offer once per page load, often before the
 * app has started and long before a menu is opened, so it is kept here (window.__mrInstall) until a button needs it.
 */
export const INSTALL_SCRIPT = `(function(){var w=window,t=function(){w.dispatchEvent(new Event("mr-install"))};
w.addEventListener("beforeinstallprompt",function(e){e.preventDefault();w.__mrInstall=e;w.__mrInstalled=false;try{localStorage.removeItem("mr-installed")}catch(x){}t()});
w.addEventListener("appinstalled",function(){w.__mrInstall=null;w.__mrInstalled=true;try{localStorage.setItem("mr-installed","1")}catch(x){}t()})})()`;
