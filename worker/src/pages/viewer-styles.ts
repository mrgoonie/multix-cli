/** Styles of previews on the library page and of the full-screen viewer (client/viewer.ts). */

export const VIEWER_STYLES = `
.lib-thumb video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.lib-length{position:absolute;z-index:1;right:4px;bottom:4px;padding:1px 6px;border-radius:var(--mx-radius-sm);background:color-mix(in srgb,black 72%,transparent);color:white;font-size:11px;line-height:1.5}
[data-view=list] .lib-length{display:none}
.lib-large :is(video,audio){display:block;width:100%;max-height:50vh;border-radius:var(--mx-radius-sm)}
.lib-large video{background:black}
.js .lib-large img{cursor:zoom-in}
.lib-actions{margin-bottom:var(--mx-space-3)}
.view{width:100vw;height:100vh;height:100dvh;max-width:none;max-height:none;margin:0;padding:0;border:0;background:var(--mx-bg);color:var(--mx-text)}
.view[open]{display:flex;flex-direction:column}
.view::backdrop{background:var(--mx-bg)}
.view-head{flex:none;display:flex;justify-content:space-between;align-items:center;gap:var(--mx-space-3);padding:var(--mx-space-3) var(--mx-space-4);border-bottom:1px solid var(--mx-line)}
.view-head>:first-child{min-width:0}.view-head>:last-child{flex:none}
.view-head h2{margin:0;font-size:var(--mx-text-md);line-height:1.4;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.view-head p{margin:0;font-size:var(--mx-text-sm)}
.view .btn{min-height:40px;min-width:44px}
.view-body{flex:1;min-height:0;display:flex;background:var(--mx-bg-deep)}
.view-stage{flex:1;min-width:0;min-height:0;position:relative}
.view-tools{flex:none;padding:var(--mx-space-3) var(--mx-space-4);border-top:1px solid var(--mx-line);display:grid;gap:var(--mx-space-2)}
.view-tools:empty{display:none}
.view-tools .row{justify-content:center}
.view [aria-pressed=true]{background:var(--mx-text);color:var(--mx-bg);border-color:var(--mx-text)}
.view-hint{margin:0;text-align:center;font-size:var(--mx-text-xs)}
.view-time{min-width:3.5rem;text-align:center;font-size:var(--mx-text-sm);font-variant-numeric:tabular-nums}
.view-pictures{display:flex;gap:2px}
.view-pictures figure{flex:1;min-width:0;min-height:0;margin:0;display:flex;flex-direction:column}
.view-pictures figcaption{flex:none;padding:var(--mx-space-1) var(--mx-space-3);font-size:var(--mx-text-sm);text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;background:var(--mx-surface)}
.view-picture{flex:1;min-height:0;position:relative;overflow:hidden;touch-action:none;cursor:grab;background:repeating-conic-gradient(var(--mx-glow-soft) 0 25%,transparent 0 50%) 0 0/20px 20px}
.view-picture:active{cursor:grabbing}
.view-picture:focus-visible{outline-offset:-3px}
.view-picture img{position:absolute;top:0;left:0;max-width:none;transform-origin:0 0;user-select:none}
.view-video video{position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:black}
.view-audio{display:grid;align-content:center;gap:var(--mx-space-3);padding:var(--mx-space-4)}
.view-wave{position:relative;width:min(960px,100%);height:min(220px,40vh);margin:0 auto;border-radius:var(--mx-radius-md)}
.view-wave canvas{position:absolute;inset:0;width:100%;height:100%}
.view-wave input{position:absolute;inset:0;width:100%;height:100%;margin:0;opacity:0;cursor:pointer}
.view-wave:has(input:focus-visible){outline:2px solid var(--mx-focus);outline-offset:4px}
.view-scrub{width:100%;height:28px;margin:0;accent-color:var(--mx-text);cursor:pointer}
.view-frame iframe{position:absolute;inset:0;width:100%;height:100%;border:0;background:var(--mx-bg-deep)}
.view-loading{position:absolute;inset:0;margin:0;display:grid;place-items:center;color:var(--mx-text-muted);background:var(--mx-bg-deep)}
.view-problem{margin:auto;padding:var(--mx-space-5);max-width:34rem;text-align:center}
.view-problem .row{justify-content:center;margin-top:var(--mx-space-4)}
@media (max-width:640px){
.view-pictures.two{flex-direction:column}
.view-head,.view-tools{padding:var(--mx-space-2) var(--mx-space-3)}
.view-tools .row{gap:var(--mx-space-1) var(--mx-space-2)}
.view-tools .view-time{min-width:3rem}
}
`;
