// The page the user opens for a rough version. What Alfred made is shown in a frame that can run its own
// scripts and nothing more: it reaches no network, no file and no other page, whichever browser opens it.

const attribute = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");
const inText = (text: string) => attribute(text).replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/**
 * What the page may load: only what is written in it. The frame's own page has these rules too, as one
 * given in `srcdoc` takes its parent's, and `frame-src` keeps the frame from going anywhere else.
 */
const RULES = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  ...["img-src data: blob:", "font-src data:", "media-src data: blob:"],
  ...["frame-src 'none'", "form-action 'none'", "base-uri 'none'", "webrtc 'block'"],
].join("; ");

/** `made`, the page as he wrote it, inside one that holds it. */
export const holding = (title: string, made: string): string => `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${RULES}">
<meta name="referrer" content="no-referrer">
<title>Rough version: ${inText(title)}</title>
<style>
  body { margin: 0; height: 100vh; display: flex; flex-direction: column; font: 14px system-ui, sans-serif; }
  p { margin: 0; padding: 8px 14px; background: #222; color: #fff; }
  iframe { flex: 1; border: 0; background: #fff; }
</style>
<p>A rough version, to throw away: ${inText(title)}. Nothing in it is real.</p>
<iframe title="The rough version" sandbox="allow-scripts" srcdoc="${attribute(made)}"></iframe>
`;
