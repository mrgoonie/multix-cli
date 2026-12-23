/** Styles only the usage tabs need, on the same design tokens as page-styles.ts. */

export const USAGE_STYLES = `
.usage-head{margin-bottom:var(--mx-space-5)}
.usage-head h1{font-size:var(--mx-text-2xl)}
.usage-head .lede{font-size:var(--mx-text-md);margin-top:var(--mx-space-2);margin-bottom:0}
.stat{min-width:0}
.stat dd{overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.stat dd.sub{font-size:var(--mx-text-xs);letter-spacing:0;color:var(--mx-text-muted)}
.grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));gap:var(--mx-space-4);margin-bottom:var(--mx-space-4)}
.grid2>.card{margin-bottom:0;min-width:0}
.card .spread h2{margin-bottom:0}
.card>.spread{margin-bottom:var(--mx-space-3)}
.scroll{overflow-x:auto;-webkit-overflow-scrolling:touch}
table.data{font-size:var(--mx-text-sm)}
table.data th{text-align:left;font-size:var(--mx-text-xs);font-weight:500;color:var(--mx-text-muted);padding:var(--mx-space-1) var(--mx-space-3) var(--mx-space-2) 0;border-bottom:1px solid var(--mx-line-strong);white-space:nowrap}
table.data td{padding:var(--mx-space-2) var(--mx-space-3) var(--mx-space-2) 0;white-space:nowrap;vertical-align:top;overflow-wrap:normal}
table.data td.wrap{white-space:normal;overflow-wrap:anywhere;min-width:130px}
table.data th:last-child,table.data td:last-child{padding-right:0}
.grid2 table.data td,.grid2 table.data th{padding-right:var(--mx-space-2)}
.grid2 table.data td.wrap{min-width:110px}
table.data .num{text-align:right;font-variant-numeric:tabular-nums}
.est{color:var(--mx-text-muted);font-size:var(--mx-text-xs)}
.unknown{color:var(--mx-warn)}
.run-succeeded{color:var(--mx-ok)}
.run-failed,.run-timed_out,.run-rejected{color:var(--mx-danger)}
.run-canceled,.run-submitted{color:var(--mx-text-muted)}
.chart{overflow-x:auto;margin-bottom:var(--mx-space-2)}
.chart svg{display:block;width:100%;min-width:560px;height:auto}
.chart text{fill:var(--mx-text-muted);font:11px var(--mx-font-sans)}
.chart .grid{stroke:var(--mx-line);stroke-width:1}
.c-actual,.c-span{fill:var(--mx-accent)}
.c-est{fill:var(--mx-accent);fill-opacity:.4}
.c-unknown{fill:var(--mx-warn)}
.c-track{fill:var(--mx-line-strong)}
.legend{display:flex;gap:var(--mx-space-4);flex-wrap:wrap;font-size:var(--mx-text-xs);color:var(--mx-text-muted);margin-bottom:var(--mx-space-2)}
.swatch{display:inline-block;width:10px;height:10px;border-radius:2px;margin-right:6px;background:var(--mx-accent)}
.swatch.est{opacity:.4}
.swatch.unknown{background:var(--mx-warn);border-radius:50%}
.bar{height:8px;border-radius:var(--mx-radius-pill);background:var(--mx-line-strong);overflow:hidden;margin:var(--mx-space-2) 0}
.bar>span{display:block;height:100%;background:var(--mx-accent)}
.bar.near>span{background:var(--mx-warn)}
.bar.over>span{background:var(--mx-danger)}
.budget{padding:var(--mx-space-3) 0;border-top:1px solid var(--mx-line)}
.budget:first-of-type{border-top:0;padding-top:0}
.budget strong{font-weight:500}
.form-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,180px),1fr));gap:var(--mx-space-3);align-items:end;margin-bottom:var(--mx-space-3)}
.form-grid label{display:grid;gap:var(--mx-space-1);font-size:var(--mx-text-sm);color:var(--mx-text-muted);min-width:0}
.form-grid input,.form-grid select{width:100%;min-width:0;min-height:40px;background:var(--mx-bg-deep);color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);padding:var(--mx-space-2) var(--mx-space-3);font:inherit;font-size:var(--mx-text-sm)}
.form-grid select:focus-visible{outline:2px solid var(--mx-focus);outline-offset:1px}
details>summary{cursor:pointer;font-size:var(--mx-text-sm);color:var(--mx-text-muted);min-height:32px}
details[open]>summary{margin-bottom:var(--mx-space-3)}
.facts{display:grid;grid-template-columns:minmax(110px,auto) minmax(0,1fr);gap:var(--mx-space-2) var(--mx-space-4);margin:0;font-size:var(--mx-text-sm)}
.facts dt{color:var(--mx-text-muted)}
.facts dd{margin:0;overflow-wrap:anywhere}
.pager{display:flex;gap:var(--mx-space-2);margin-top:var(--mx-space-3)}
@media (max-width:640px){.form-grid input,.form-grid select{font-size:var(--mx-text-md)}.stats{grid-template-columns:repeat(2,minmax(0,1fr))}.stat{padding:var(--mx-space-3)}}
`;
