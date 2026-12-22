export const CSS = `
:root {
  --bg: #f6f5f2; --panel: #ffffff; --ink: #1d1d1f; --muted: #6e6e73; --line: #e3e1dc;
  --accent: #3b5bdb; --chip: #efede8; --radius: 14px;
  color-scheme: light;
}
@media (prefers-color-scheme: dark) {
  :root { --bg: #151517; --panel: #1f1f22; --ink: #f2f2f4; --muted: #9a9aa2; --line: #2e2e33; --chip: #2a2a2e; color-scheme: dark; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--ink); font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", system-ui, sans-serif; }
a { color: inherit; }
header.top { position: sticky; top: 0; z-index: 2; background: color-mix(in srgb, var(--bg) 88%, transparent); backdrop-filter: blur(10px);
  border-bottom: 1px solid var(--line); }
header.top .in { max-width: 1080px; margin: 0 auto; padding: 10px 16px; display: flex; gap: 14px; align-items: center; flex-wrap: wrap; }
header.top .brand { font-weight: 700; text-decoration: none; letter-spacing: -0.01em; }
header.top nav { display: flex; gap: 12px; }
header.top nav a { color: var(--muted); text-decoration: none; }
header.top nav a.on { color: var(--ink); font-weight: 600; }
header.top form { margin-left: auto; flex: 1 1 200px; max-width: 320px; }
input[type=search] { width: 100%; padding: 7px 12px; border-radius: 999px; border: 1px solid var(--line); background: var(--panel); color: var(--ink); font: inherit; }
main { max-width: 1080px; margin: 0 auto; padding: 20px 16px 60px; }
h1 { font-size: 28px; letter-spacing: -0.02em; margin: 6px 0 4px; }
h2 { font-size: 18px; margin: 28px 0 10px; }
.muted { color: var(--muted); }
.grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 14px; }
.tile { display: flex; flex-direction: column; gap: 10px; padding: 16px; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); text-decoration: none; }
.tile:hover { border-color: var(--accent-c, var(--accent)); }
.tile .row { display: flex; gap: 12px; align-items: center; }
.icon { width: 52px; height: 52px; border-radius: 12px; overflow: hidden; flex: none; box-shadow: 0 0 0 1px var(--line); }
.icon svg { width: 100%; height: 100%; display: block; }
.icon.sm { width: 28px; height: 28px; border-radius: 7px; }
.tile .name { font-weight: 650; }
.tile .sub { color: var(--muted); font-size: 13px; }
.facts { display: flex; gap: 6px; flex-wrap: wrap; font-size: 12px; }
.chip { background: var(--chip); padding: 2px 8px; border-radius: 999px; color: var(--muted); white-space: nowrap; }
.chip.warn { color: #b54708; }
.chip.ok { color: #1a7f37; }
.tabs { display: flex; gap: 6px; flex-wrap: wrap; margin: 14px 0; }
.tabs a { padding: 5px 12px; border-radius: 999px; background: var(--chip); text-decoration: none; color: var(--muted); font-size: 14px; }
.tabs a.on { background: var(--ink); color: var(--bg); }
.list { display: flex; flex-direction: column; gap: 10px; }
.card { display: flex; gap: 14px; padding: 14px; background: var(--panel); border: 1px solid var(--line); border-radius: var(--radius); text-decoration: none; }
.card:hover { border-color: var(--accent); }
.card img { width: 64px; height: 64px; object-fit: cover; border-radius: 8px; flex: none; background: var(--chip); }
.card .body { min-width: 0; flex: 1; }
.card .title { font-weight: 600; overflow-wrap: anywhere; }
.card .meta { color: var(--muted); font-size: 13px; display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
.card .excerpt { margin-top: 4px; color: var(--muted); font-size: 14px; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.removed { opacity: .55; }
.pager { display: flex; justify-content: space-between; margin-top: 18px; }
.pager a { text-decoration: none; padding: 6px 12px; border: 1px solid var(--line); border-radius: 999px; background: var(--panel); }
.msg { padding: 12px 14px; border-radius: 12px; margin: 10px 0; background: var(--panel); border: 1px solid var(--line); white-space: pre-wrap; overflow-wrap: anywhere; }
.msg.user { background: var(--chip); }
.msg .who { font-size: 12px; color: var(--muted); margin-bottom: 4px; text-transform: capitalize; }
.kv { display: grid; grid-template-columns: max-content 1fr; gap: 6px 16px; font-size: 14px; }
.kv dt { color: var(--muted); }
.kv dd { margin: 0; overflow-wrap: anywhere; }
pre.json { background: var(--panel); border: 1px solid var(--line); border-radius: 12px; padding: 12px; overflow-x: auto; font-size: 12px; }
.hero { display: flex; gap: 16px; align-items: center; margin-bottom: 8px; }
.hero .icon { width: 72px; height: 72px; border-radius: 16px; }
button.link { background: none; border: 0; color: var(--muted); cursor: pointer; font: inherit; padding: 0; text-decoration: underline; }
.src-badge { display: inline-flex; gap: 6px; align-items: center; }
`;
