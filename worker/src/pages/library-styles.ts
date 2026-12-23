/** Styles of the media library tab, on the same design tokens as page-styles.ts. */

export const LIBRARY_STYLES = `
.content:has(.lib){max-width:none}
.js-only{display:none}.js .js-only:not([hidden]){display:revert}.js .btn.js-only:not([hidden]){display:inline-flex}
.lib{display:grid;grid-template-columns:200px minmax(0,1fr);gap:var(--mx-space-5);align-items:start;margin-bottom:var(--mx-space-5)}
.lib.has-detail{grid-template-columns:200px minmax(0,1fr) 340px}
.lib-main{min-width:0}
.lib-folders-btn{display:none}
#lib-tree{display:block;position:static;width:auto;height:auto;margin:0;padding:0;border:0;background:none;color:inherit;overflow:visible;font-size:var(--mx-text-sm)}
#lib-tree ul{list-style:none;margin:0;padding:0}
#lib-tree ul ul{padding-left:var(--mx-space-3);border-left:1px solid var(--mx-line);margin-left:var(--mx-space-2)}
#lib-tree a{display:flex;justify-content:space-between;align-items:center;gap:var(--mx-space-2);padding:var(--mx-space-1) var(--mx-space-2);min-height:34px;border-radius:var(--mx-radius-sm);text-decoration:none;color:var(--mx-text-muted)}
#lib-tree a:hover,#lib-tree a[aria-current]{color:var(--mx-text);background:var(--mx-glow-soft)}
#lib-tree h2:not(:first-child){margin-top:var(--mx-space-5)}
#lib-tree a span{overflow-wrap:anywhere}
#lib-tree a small{flex:none}
.lib-smart{margin:0 0 var(--mx-space-4);font-size:var(--mx-text-sm)}.lib-smart p{margin:0 0 var(--mx-space-2)}.lib-smart .lib-fields{margin:var(--mx-space-2) 0;max-width:320px}.lib-smart strong{font-weight:500}
#lib-tree details{margin-top:var(--mx-space-3)}
.lib-fields{display:grid;gap:var(--mx-space-3);justify-items:start;margin-bottom:var(--mx-space-4)}
.lib-fields textarea{width:100%;background:var(--mx-bg-deep);color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);padding:var(--mx-space-2) var(--mx-space-3);font:inherit;resize:vertical}
@media (max-width:640px){.lib-fields textarea{font-size:var(--mx-text-md)}}
.lib-fields label:not(.lib-check),.lib-search label{display:grid;gap:var(--mx-space-1);width:100%;min-width:0;font-size:var(--mx-text-sm);color:var(--mx-text-muted)}
.lib-check{display:flex;gap:var(--mx-space-2);align-items:center;min-height:32px;font-size:var(--mx-text-sm)}
.lib input:is([type=text],[type=search],[type=number]),.lib select{width:100%;min-width:0;min-height:40px;background:var(--mx-bg-deep);color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);padding:var(--mx-space-2) var(--mx-space-3);font:inherit;font-size:var(--mx-text-sm)}
.lib select:focus-visible{outline:2px solid var(--mx-focus);outline-offset:1px}
.lib input[type=checkbox]{width:18px;height:18px;margin:0;accent-color:var(--mx-text)}
.lib-two{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--mx-space-3);width:100%}
.lib-filters{margin-bottom:var(--mx-space-4)}
.lib-search{display:grid;grid-template-columns:minmax(0,1fr) 150px auto auto;gap:var(--mx-space-2);align-items:end;margin-bottom:var(--mx-space-2)}
.lib-search .btn{min-height:40px}
.lib-tools{margin-bottom:var(--mx-space-3)}.lib-tools h2{margin:0}
.lib-items{list-style:none;margin:0 0 var(--mx-space-4);padding:0;display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:var(--mx-space-3)}
.lib-day{margin:var(--mx-space-4) 0 var(--mx-space-3);font-size:var(--mx-text-sm);color:var(--mx-text-muted)}
.lib-item{min-width:0}
.lib-card{position:relative;display:grid;gap:2px;padding:var(--mx-space-2);border:1px solid var(--mx-line);border-radius:var(--mx-radius-md);background:var(--mx-surface);height:100%;align-content:start}
.lib-item:hover .lib-card{border-color:var(--mx-line-strong)}
.lib-item:has(.lib-pick :checked) .lib-card{border-color:var(--mx-text);box-shadow:0 0 0 1px var(--mx-text)}
.lib-item:has([aria-current]) .lib-card{background:var(--mx-glow-soft)}
.lib-open{display:grid;gap:2px;text-decoration:none;min-width:0;border-radius:var(--mx-radius-sm)}
.lib-pick{position:absolute;z-index:1;top:0;left:0;width:44px;height:44px;display:grid;place-items:center;cursor:pointer}
.lib-pick input{box-shadow:0 0 0 3px var(--mx-surface)}
.lib-thumb{position:relative;display:grid;place-items:center;aspect-ratio:1;border-radius:var(--mx-radius-sm);background:var(--mx-bg-deep);overflow:hidden}
.lib-thumb img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.lib-type{font-family:var(--mx-font-mono);font-size:var(--mx-text-sm);color:var(--mx-text-muted)}
.lib-name{font-size:var(--mx-text-sm);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin-top:var(--mx-space-1)}
.lib-meta,.lib-time{font-size:var(--mx-text-xs);color:var(--mx-text-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.lib-marks{display:flex;flex-wrap:wrap;gap:var(--mx-space-1) var(--mx-space-2);align-items:center;font-size:var(--mx-text-xs)}
.lib-marks:empty,.lib-error:empty,.lib-status:empty{display:none}
.lib-fav{color:var(--mx-danger)}
.lib-dot{width:10px;height:10px;border-radius:50%;flex:none}
.c-red{background:crimson}.c-orange{background:darkorange}.c-yellow{background:gold}.c-green{background:mediumseagreen}.c-blue{background:dodgerblue}.c-purple{background:mediumorchid}.c-gray{background:gray}
.lib-review{border:1px solid currentColor;border-radius:var(--mx-radius-pill);padding:0 7px}
.r-approved{color:var(--mx-ok)}.r-rejected{color:var(--mx-danger)}.r-needs_review{color:var(--mx-warn)}
.lib-error{color:var(--mx-danger);font-size:var(--mx-text-xs);margin:0}
.btn.lib-retry{position:absolute;top:44px;left:var(--mx-space-3);right:var(--mx-space-3);z-index:1;background:var(--mx-surface-raised)}
.lib-large{position:relative}
[data-view=list] .lib-items{grid-template-columns:minmax(0,1fr);gap:0}
[data-view=list] .lib-card{grid-template-columns:44px minmax(0,1fr) 120px minmax(90px,auto);align-items:center;gap:var(--mx-space-2);border-width:0 0 1px;border-radius:0;background:none;padding:var(--mx-space-1) 0}
[data-view=list] .lib-pick{position:static}
[data-view=list] .lib-open{grid-template-columns:44px minmax(0,1fr);column-gap:var(--mx-space-3);align-items:center}
[data-view=list] .lib-thumb{grid-row:1/3;width:44px}
[data-view=list] .lib-type{font-size:10px}
[data-view=list] .lib-name{margin:0;align-self:end}[data-view=list] .lib-meta{align-self:start}
[data-view=list] .lib-error{grid-column:2/-1}
[data-view=list] .lib-marks{justify-content:end}
[data-view=list] .btn.lib-retry{position:static;grid-column:2/-1}
[data-view=masonry] .lib-thumb:has(img){aspect-ratio:auto;min-height:44px}
[data-view=masonry] .lib-thumb img{position:relative;height:auto}
[data-view=masonry] .lib-thumb:has(img) .lib-type{position:absolute}
[data-view=masonry] .lib-card{height:auto}
[data-view=masonry] .lib-items.packed{grid-auto-rows:4px;row-gap:0}
.lib-bulk{position:sticky;bottom:var(--mx-space-3);z-index:3;background:var(--mx-surface-raised);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-lg);padding:var(--mx-space-3);margin:var(--mx-space-4) 0;box-shadow:var(--mx-shadow-lg);max-height:70vh;overflow:auto}
.js .lib-bulk:not(.on){display:none}
.lib-bulk details{margin-top:var(--mx-space-2)}
.lib-bulk strong{font-weight:500;font-size:var(--mx-text-sm);margin-right:var(--mx-space-2)}
.lib-status{position:fixed;z-index:30;top:var(--mx-space-4);left:50%;transform:translateX(-50%);width:max-content;max-width:calc(100vw - 2*var(--mx-space-4));margin:0;padding:var(--mx-space-2) var(--mx-space-4);font-size:var(--mx-text-sm);background:var(--mx-text);color:var(--mx-bg);border-radius:var(--mx-radius-md);box-shadow:var(--mx-shadow-lg)}
.lib-keys{margin-top:var(--mx-space-4)}
kbd{font-family:var(--mx-font-mono);font-size:var(--mx-text-xs);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-sm);padding:1px 6px;white-space:nowrap}
.lib-detail{position:sticky;top:var(--mx-space-4);max-height:calc(100vh - 2*var(--mx-space-4));overflow:auto;margin:0;min-width:0;padding:var(--mx-space-4)}
.lib-detail[hidden]{display:none}
.lib-detail-head{display:flex;justify-content:space-between;align-items:start;gap:var(--mx-space-3);margin-bottom:var(--mx-space-3)}
.lib-detail-head h2{margin:0;font-size:var(--mx-text-md);line-height:1.4}
.lib-detail-head h2:focus{outline:none}
.lib-detail-head .btn{flex:none}
.lib-large{margin-bottom:var(--mx-space-3)}
.lib-large .lib-thumb{aspect-ratio:auto;min-height:120px}
.lib-large .lib-thumb img{position:relative;height:auto;max-height:50vh;object-fit:contain}
.lib-large .lib-thumb:has(img) .lib-type{position:absolute}
.lib-detail .facts{grid-template-columns:auto minmax(0,1fr);margin-bottom:var(--mx-space-4)}
@media (max-width:1250px){
.lib,.lib.has-detail{grid-template-columns:180px minmax(0,1fr)}
.lib-detail{position:fixed;inset:0 0 0 auto;width:min(420px,100vw);max-height:none;z-index:20;border-radius:0;background:var(--mx-surface-raised);box-shadow:var(--mx-shadow-lg)}
}
@media (max-width:900px){
.lib,.lib.has-detail{grid-template-columns:minmax(0,1fr);gap:var(--mx-space-3)}
.lib-folders-btn{display:inline-flex}
#lib-tree[popover]{display:none}
#lib-tree[popover]:popover-open{display:block;position:fixed;inset:0 auto 0 0;width:min(320px,88vw);height:100%;overflow:auto;padding:var(--mx-space-5) var(--mx-space-4);background:var(--mx-surface-raised);border-right:1px solid var(--mx-line-strong)}
#lib-tree a{min-height:44px}
#lib-tree::backdrop{background:var(--mx-bg-deep);opacity:.7}
}
@media (max-width:640px){
.lib input:is([type=text],[type=search],[type=number]),.lib select{font-size:var(--mx-text-md)}
.lib-search{grid-template-columns:minmax(0,1fr) auto auto}
.lib-search label:first-child{grid-column:1/-1}
.lib-items{grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--mx-space-2)}
[data-view=list] .lib-card{grid-template-columns:44px minmax(0,1fr) auto}
[data-view=list] .lib-card{row-gap:0}
[data-view=list] .lib-time{display:none}
[data-view=list] .lib-open{grid-column:2/-1}
[data-view=list] .lib-marks{grid-column:2/-1;justify-content:start;padding-left:calc(44px + var(--mx-space-3))}
.lib-detail{width:100vw}
.lib-tools .seg{width:100%}.lib-tools .seg a{flex:1;justify-content:center;min-height:36px;padding:4px}
.lib-bulk{bottom:0;margin-inline:calc(-1*var(--mx-space-2))}
}
`;
