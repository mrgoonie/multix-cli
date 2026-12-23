/** Styles of the isolated viewer page (viewer-frame.ts), on the design tokens. */

export const FRAME_STYLES = `
*{box-sizing:border-box}
html,body{height:100%;margin:0}
body{background:var(--mx-bg-deep);color:var(--mx-text);font:400 var(--mx-text-md)/1.6 var(--mx-font-sans);overflow-wrap:anywhere}
:focus-visible{outline:2px solid var(--mx-focus);outline-offset:-2px}
main{height:100%;display:flex;flex-direction:column}
p{margin:0 0 var(--mx-space-3)}
.muted{color:var(--mx-text-muted)}
.row{display:flex;gap:var(--mx-space-2);align-items:center;flex-wrap:wrap;justify-content:center}
.bar{flex:none;padding:var(--mx-space-3);border-top:1px solid var(--mx-line);background:var(--mx-surface);font-size:var(--mx-text-sm)}
.btn{min-width:44px;min-height:40px;padding:var(--mx-space-1) var(--mx-space-3);background:transparent;color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);font:500 var(--mx-text-sm)/1.4 var(--mx-font-sans);cursor:pointer}
.btn:hover{border-color:var(--mx-text-muted)}
.btn:focus-visible{outline-offset:2px}
.view-time{font-variant-numeric:tabular-nums;white-space:nowrap}
.note{flex:none;margin:0;padding:var(--mx-space-2) var(--mx-space-4);background:var(--mx-surface);border-bottom:1px solid var(--mx-line);font-size:var(--mx-text-sm)}
.text{flex:1;min-height:0;overflow:auto;padding:var(--mx-space-5) max(var(--mx-space-4),calc((100% - 46rem)/2)) var(--mx-space-7)}
.text :is(h1,h2,h3,h4,h5,h6){font-weight:500;line-height:1.25;margin:var(--mx-space-5) 0 var(--mx-space-3)}
.text>:first-child{margin-top:0}
.text h1{font-size:var(--mx-text-2xl)}.text h2{font-size:var(--mx-text-xl)}.text :is(h3,h4,h5,h6){font-size:var(--mx-text-lg)}
.text pre,.text code{font-family:var(--mx-font-mono);font-size:.8125rem}
.text pre{white-space:pre-wrap;margin:0 0 var(--mx-space-3)}
.markdown pre{white-space:pre;overflow-x:auto;overflow-wrap:normal;padding:var(--mx-space-3);background:var(--mx-surface);border:1px solid var(--mx-line);border-radius:var(--mx-radius-md)}
.markdown :not(pre)>code{background:var(--mx-glow-soft);border-radius:4px;padding:1px 4px}
.text blockquote{margin:0 0 var(--mx-space-3);padding-left:var(--mx-space-4);border-left:2px solid var(--mx-line-strong);color:var(--mx-text-muted)}
.text hr{border:0;border-top:1px solid var(--mx-line-strong);margin:var(--mx-space-5) 0}
.text ul,.text ol{padding-left:var(--mx-space-5);margin:0 0 var(--mx-space-3)}
.wide{overflow-x:auto;margin-bottom:var(--mx-space-3)}
.text table{border-collapse:collapse;font-size:var(--mx-text-sm)}
.text :is(th,td){border:1px solid var(--mx-line-strong);padding:var(--mx-space-1) var(--mx-space-3);text-align:left}
.link{text-decoration:underline;text-decoration-color:var(--mx-line-strong)}
.text .cues{list-style:none;padding:0}
.cues li{display:grid;grid-template-columns:4.5rem minmax(0,1fr);gap:var(--mx-space-3);padding:var(--mx-space-2) 0;border-bottom:1px solid var(--mx-line)}
.cues p{margin:0;white-space:pre-line}
.cues time{font-family:var(--mx-font-mono);font-size:var(--mx-text-sm);color:var(--mx-text-muted);line-height:1.8}
.model{flex:1;min-height:0;position:relative}
.model canvas{position:absolute;inset:0;width:100%;height:100%;touch-action:none;cursor:grab}
.model canvas:active{cursor:grabbing}
.pages{flex:1;min-height:0;overflow:auto;position:relative;padding:12px;text-align:center}
.sheet{position:relative;display:block;width:max-content;margin:0 auto 12px;background:white;color:black;text-align:left;box-shadow:0 0 0 1px var(--mx-line-strong)}
.sheet>canvas{display:block;width:100%;height:100%}
.sheet>p{padding:var(--mx-space-4)}
.textLayer{position:absolute;inset:0;overflow:clip;line-height:1;text-align:initial;text-size-adjust:none;forced-color-adjust:none;transform-origin:0 0;color-scheme:only light;--scale-round-x:1px;--scale-round-y:1px;--min-font-size:1;--text-scale-factor:calc(var(--total-scale-factor)*var(--min-font-size));--min-font-size-inv:calc(1/var(--min-font-size))}
.textLayer :is(span,br){color:transparent;position:absolute;white-space:pre;cursor:text;transform-origin:0 0}
.textLayer>:not(.markedContent),.textLayer .markedContent span:not(.markedContent){--font-height:0;--scale-x:1;--rotate:0deg;font-size:calc(var(--text-scale-factor)*var(--font-height));transform:rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv))}
.textLayer .markedContent{display:contents}
.textLayer ::selection{background:color-mix(in srgb,royalblue 35%,transparent)}
@media (max-width:640px){.view-time{order:-1;width:100%;text-align:center}}
`;
