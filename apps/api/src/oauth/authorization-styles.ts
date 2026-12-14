/** OAuth HTML consumes the same Console token stylesheet as the Portal. */
export const authorizationStyles = `
:root{color-scheme:light;font-family:"Inter","Segoe UI","PingFang SC","Microsoft YaHei",system-ui,sans-serif;color:var(--mc-text);background:var(--mc-surface-0);font-synthesis:none;-webkit-font-smoothing:antialiased}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;min-height:100dvh}
main{width:min(100%,480px);margin:auto;padding:clamp(2rem,8vh,5rem) 24px var(--mc-space-12)}
.brand{display:flex;align-items:center;gap:var(--mc-space-2);font-weight:var(--mc-weight-semibold);font-size:var(--mc-text-lg);margin-bottom:var(--mc-space-12)}
.brand img{width:32px;height:32px;border-radius:var(--mc-r-md)}
.connection{display:flex;justify-content:center;align-items:center;gap:var(--mc-space-3);margin-bottom:var(--mc-space-6)}
.mark,.app-mark{position:relative;display:grid;place-items:center;width:64px;height:64px;overflow:hidden;border-radius:var(--mc-r-xl);background:var(--mc-surface-2);box-shadow:var(--mc-hairline-muted);font-size:var(--mc-text-xl);font-weight:var(--mc-weight-semibold)}
.mark img,.app-mark img{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
.bridge{display:flex;align-items:center;gap:var(--mc-space-1);color:var(--mc-text-faint)}
.bridge:before,.bridge:after{content:"";display:block;width:14px;border-top:1px dashed var(--mc-border-strong)}
.bridge svg{width:24px;height:24px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
h1{margin:0;text-align:center;font-size:var(--mc-text-display);line-height:var(--mc-leading-display);font-weight:var(--mc-weight-semibold)}
.lead{margin:var(--mc-space-3) 0 var(--mc-space-6);color:var(--mc-text-secondary);font-size:var(--mc-text-md);line-height:var(--mc-leading-md);text-align:center;overflow-wrap:anywhere}
.lead strong{font-weight:var(--mc-weight-semibold);color:var(--mc-text)}
.context{display:grid;gap:var(--mc-space-2);margin:0 0 var(--mc-space-6);padding:var(--mc-space-4);border-radius:var(--mc-r-lg);background:var(--mc-surface-1);box-shadow:var(--mc-hairline-muted);overflow-wrap:anywhere}
.context p{margin:0;color:var(--mc-text-secondary);font-size:var(--mc-text-sm);line-height:var(--mc-leading-sm)}
form{display:grid;gap:var(--mc-space-4)}
.field{display:grid;gap:var(--mc-space-2)}
label{font-size:var(--mc-text-sm);font-weight:var(--mc-weight-medium)}
input:not([type=hidden]){display:block;width:100%;min-width:0;min-height:44px;border:0;border-radius:var(--mc-r-sm);background:var(--mc-surface-0);box-shadow:var(--mc-el-control);color:var(--mc-text);padding:var(--mc-space-3);font:inherit;font-size:var(--mc-text-md)}
input:not([type=hidden]):focus-visible,button:focus-visible,a:focus-visible,summary:focus-visible{outline:2px solid var(--mc-border-focus);outline-offset:3px}
button,.action{display:flex;align-items:center;justify-content:center;width:100%;min-height:44px;padding:var(--mc-space-3) var(--mc-space-4);border:0;border-radius:var(--mc-r-sm);background:var(--mc-accent);color:var(--mc-text-inverse);font:inherit;font-size:var(--mc-text-md);font-weight:var(--mc-weight-semibold);cursor:pointer;text-decoration:none;box-shadow:var(--mc-el-brand)}
button:hover,.action:hover{background:var(--mc-accent-hover)}
.error{margin:0 0 var(--mc-space-4);padding:var(--mc-space-3);border-radius:var(--mc-r-md);background:var(--mc-danger-bg);color:var(--mc-danger-fg);font-size:var(--mc-text-sm);line-height:var(--mc-leading-sm)}
.note{margin:var(--mc-space-5) 0 0;color:var(--mc-text-secondary);font-size:var(--mc-text-sm);line-height:var(--mc-leading-sm);text-align:center;overflow-wrap:anywhere}
.cancel{display:block;margin:var(--mc-space-4) 0 0;text-align:center;color:var(--mc-text-secondary);font-size:var(--mc-text-sm);text-decoration:none}
.cancel:hover{color:var(--mc-text);text-decoration:underline}
.result-mark{display:grid;place-items:center;width:64px;height:64px;border-radius:50%;margin:0 auto var(--mc-space-5)}
.result-mark svg{width:32px;height:32px;stroke:currentColor;fill:none;stroke-width:1.75;stroke-linecap:round;stroke-linejoin:round}
.result-mark.success{background:var(--mc-success-bg);color:var(--mc-success-fg)}
.result-mark.failure{background:var(--mc-danger-bg);color:var(--mc-danger-fg)}
details{padding:var(--mc-space-3);background:var(--mc-surface-1);box-shadow:var(--mc-hairline-muted);border-radius:var(--mc-r-md);margin:0 0 var(--mc-space-6);font-size:var(--mc-text-sm);color:var(--mc-text-secondary);overflow-wrap:anywhere}
summary{cursor:pointer;font-weight:var(--mc-weight-medium)}
details p{margin:var(--mc-space-2) 0 0}
@media(max-width:480px){main{padding:var(--mc-space-8) 20px var(--mc-space-8)}.brand{margin-bottom:var(--mc-space-10)}}
`;
