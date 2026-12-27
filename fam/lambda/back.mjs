// The "Back" button added to every hosted page, and the dashboard script that returns you to where you were.
import { createHash } from "node:crypto";

// A plain link to "/", not history.back(): sites use hash routing, so history would step through their own pages.
// It lives in a shadow root on <html>, so a site's CSS cannot restyle it and a site redrawing <body> keeps it.
export const BACK_BUTTON = `<script>
(function () {
  var host = document.createElement("fam-back");
  host.attachShadow({ mode: "open" }).innerHTML =
    "<style>a{position:fixed;z-index:2147483647;left:calc(12px + env(safe-area-inset-left,0px));bottom:calc(12px + env(safe-area-inset-bottom,0px));padding:8px 16px;border-radius:999px;border:1px solid rgba(127,127,127,.45);background:#fff;color:#1f2933;font:600 15px/1.4 system-ui,sans-serif;text-decoration:none;box-shadow:0 2px 8px rgba(0,0,0,.25)}@media(prefers-color-scheme:dark){a{background:#262b31;color:#f0f3f5}}@media print{a{display:none}}</style>" +
    '<a href="/" aria-label="Back to the family home page">\\u2190 Back</a>';
  document.documentElement.appendChild(host);
})();
</script>`;

// Remembers how far down the dashboard was (per tab) and returns there, however you come back to it.
export const HOME_SCROLL_SCRIPT = `(function () {
  var key = "fam:home-scroll";
  try {
    var y = sessionStorage.getItem(key);
    if (y) scrollTo(0, Number(y));
    addEventListener("pagehide", function () {
      sessionStorage.setItem(key, String(scrollY));
    });
  } catch (e) {}
})();`;

// The dashboard's policy allows no scripts, so this one is allowed by its hash.
export const HOME_SCROLL_HASH = `'sha256-${createHash("sha256").update(HOME_SCROLL_SCRIPT).digest("base64")}'`;
