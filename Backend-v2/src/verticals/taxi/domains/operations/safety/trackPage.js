/**
 * The page a shared trip link opens (GET /api/v1/taxi/safety/track/:token). It holds no trip data itself: the script reads the token from
 * the address, asks the public JSON view (/safety/shared/:token, which shows nothing personal) every 10 seconds and writes the answer into
 * the page with textContent (never as HTML). An unknown, expired or revoked link shows the same plain message the JSON view gives.
 */
export const TRACK_PAGE_CSP = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; base-uri 'none'; form-action 'none'";

export const trackPageHtml = () => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>Live trip</title>
<style>
:root{color-scheme:light dark;--bg:#f6f7f9;--card:#fff;--text:#14181f;--muted:#5d6675;--accent:#0a7d3c;--line:#e3e6eb}
@media(prefers-color-scheme:dark){:root{--bg:#0f1216;--card:#181c22;--text:#eef1f5;--muted:#9aa3b2;--accent:#3ecf7a;--line:#2a313b}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.45 system-ui,sans-serif;padding:16px}
main{max-width:460px;margin:0 auto}h1{font-size:20px;margin:8px 0 12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px;margin-bottom:12px}
.status{font-weight:700;color:var(--accent);font-size:18px}.muted{color:var(--muted);font-size:14px}.row{margin-top:10px}
.label{font-size:12px;text-transform:uppercase;letter-spacing:.04em;color:var(--muted)}
a.btn[hidden]{display:none}
a.btn{display:block;text-align:center;background:var(--accent);color:#fff;text-decoration:none;font-weight:600;padding:12px;border-radius:12px;margin-top:12px}
</style></head><body><main>
<h1>Live trip</h1>
<div class="card" id="card"><div class="status" id="status">Loading...</div><div class="muted" id="sub"></div></div>
<div class="card" id="details" hidden>
<div class="row"><div class="label">Driver</div><div id="driver"></div></div>
<div class="row"><div class="label">Vehicle</div><div id="vehicle"></div></div>
<div class="row"><div class="label">From</div><div id="from"></div></div>
<div class="row"><div class="label">To</div><div id="to"></div></div>
<a class="btn" id="map" href="#" hidden target="_blank" rel="noopener">Open driver position in Maps</a>
</div>
<div class="muted" id="foot"></div>
</main>
<script>
(function(){
var token=location.pathname.split('/').filter(Boolean).pop();
var LABEL={searching:'Looking for a driver',accepted:'Driver is on the way',arriving:'Driver is arriving',arrived:'Driver has arrived',started:'Trip in progress',completed:'Trip completed',cancelled:'Trip cancelled'};
function $(id){return document.getElementById(id)}
function show(d){
 var key=String(d.liveStatus||d.status||'').toLowerCase();
 $('status').textContent=LABEL[key]||'Trip in progress';
 $('sub').textContent=d.live&&d.etaMinutes?'About '+d.etaMinutes+' min to go':(d.live?'':'This trip has ended');
 $('details').hidden=false;
 $('driver').textContent=d.driver&&d.driver.firstName?d.driver.firstName:'Not assigned yet';
 $('vehicle').textContent=d.vehicle?[d.vehicle.label,d.vehicle.number].filter(Boolean).join(' - '):'-';
 $('from').textContent=(d.pickup&&d.pickup.address)||'-';
 $('to').textContent=(d.drop&&d.drop.address)||'-';
 var a=$('map');
 if(d.live&&d.location&&isFinite(d.location.lat)&&isFinite(d.location.lng)){a.href='https://www.google.com/maps?q='+Number(d.location.lat)+','+Number(d.location.lng);a.hidden=false}else{a.hidden=true}
 $('foot').textContent=d.live?'This page updates by itself.':'';
 return d.live;
}
function gone(){$('status').textContent='This link is not available';$('sub').textContent='It may have expired or been turned off by the rider.';$('details').hidden=true;$('foot').textContent=''}
function load(){
 fetch('/api/v1/taxi/safety/shared/'+encodeURIComponent(token),{headers:{Accept:'application/json'}}).then(function(r){return r.json().then(function(j){return{ok:r.ok,j:j}})}).then(function(x){
  if(!x.ok||!x.j||!x.j.data){gone();return}
  if(show(x.j.data))setTimeout(load,10000);
 }).catch(function(){$('foot').textContent='Cannot reach the server. Trying again...';setTimeout(load,10000)});
}
load();
})();
</script></body></html>`;
