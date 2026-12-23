/** Styles of the run pages, on top of the library's. */

export const RUN_STYLES = `
.run{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:var(--mx-space-5);align-items:start}
html:not(.js) .run{grid-template-columns:minmax(0,1fr)}
.run-form{display:grid;gap:var(--mx-space-4);min-width:0;margin:0}
.run-form>*{margin:0}
.run-field{display:grid;gap:var(--mx-space-1);min-width:0}
.run-field label{font-size:var(--mx-text-sm);font-weight:500}
.run-field label small{font-weight:400;color:var(--mx-text-muted)}
.run-field :is(input,textarea,select){width:100%;min-width:0;min-height:40px;background:var(--mx-bg-deep);color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);padding:var(--mx-space-2) var(--mx-space-3);font:inherit;font-size:var(--mx-text-sm)}
.run-field textarea{resize:vertical;line-height:1.5}
.run-field select:focus-visible{outline:2px solid var(--mx-focus);outline-offset:1px}
.run-field input[type=checkbox]{width:18px;min-height:18px;height:18px;margin:0;accent-color:var(--mx-text)}
.run-field small{color:var(--mx-text-muted);overflow-wrap:anywhere}
.run-file{border:1px dashed var(--mx-line-strong);border-radius:var(--mx-radius-lg);padding:var(--mx-space-3);gap:var(--mx-space-2)}
.run-file.active{border-style:solid;border-color:var(--mx-text)}
.run-file.over{border-style:solid;border-color:var(--mx-focus);background:var(--mx-glow-soft)}
.run-file .lib-error{margin:0}
.run-chosen:empty{display:none}
.run-form details{border-top:1px solid var(--mx-line);padding-top:var(--mx-space-3)}
.run-form details>div{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,260px),1fr));gap:var(--mx-space-4);margin-top:var(--mx-space-3);align-items:start}
.run-files{position:sticky;top:var(--mx-space-4);display:grid;gap:var(--mx-space-3);max-height:calc(100vh - 2*var(--mx-space-4));margin:0;padding:var(--mx-space-4);overflow:auto}
html:not(.js) .run-files{display:none}
.run-files h2,.run-files p{margin:0}
.run-files :is(input,select){width:100%;min-height:40px;background:var(--mx-bg-deep);color:var(--mx-text);border:1px solid var(--mx-line-strong);border-radius:var(--mx-radius-md);padding:var(--mx-space-2) var(--mx-space-3);font:inherit;font-size:var(--mx-text-sm)}
.run-files ul{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:var(--mx-space-2)}
.run-pick{display:grid;gap:2px;width:100%;padding:var(--mx-space-2);text-align:left;font:inherit;color:inherit;background:var(--mx-surface);border:1px solid var(--mx-line);border-radius:var(--mx-radius-md);cursor:pointer}
.run-pick:hover:not(:disabled){border-color:var(--mx-line-strong)}
.run-pick:disabled{opacity:.5;cursor:default}
.run-tasks{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,300px),1fr));gap:var(--mx-space-4);align-items:start;margin-bottom:var(--mx-space-5)}
.run-tasks .card{margin:0}
.run-tasks ul{list-style:none;margin:0;padding:0}
.run-tasks a.run-go{display:grid;gap:2px;padding:var(--mx-space-2);margin-inline:calc(-1*var(--mx-space-2));min-height:44px;border-radius:var(--mx-radius-sm);text-decoration:none}
.run-tasks a.run-go:hover{background:var(--mx-glow-soft)}
.run-more>summary{min-height:44px;cursor:pointer}
.run-go small{color:var(--mx-text-muted);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.run-state pre{white-space:pre-wrap;overflow-wrap:anywhere;max-height:50vh;overflow:auto}
.run-outputs{list-style:none;padding:0;margin:0 0 var(--mx-space-3);display:grid;gap:var(--mx-space-2)}
@media (max-width:1100px){.run{grid-template-columns:minmax(0,1fr)}.run-files{position:static;max-height:none}.run-files ul{grid-template-columns:repeat(auto-fill,minmax(130px,1fr))}}
@media (max-width:640px){.run-field :is(input,textarea,select),.run-files :is(input,select){font-size:var(--mx-text-md)}}
`;
