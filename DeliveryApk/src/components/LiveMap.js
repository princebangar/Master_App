import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { LocateFixed } from 'lucide-react-native';
import { radius, shadows, space, useTheme } from '../theme';
import { useAppConfig } from '../context/AppConfigContext';
import Pressable from './Pressable';
import AppText from './AppText';

/**
 * A live map inside a WebView. With the admin's Google Maps key (Master settings > Delivery app look) it is Google Maps; with no key, or if Google
 * refuses the key, it is Leaflet + OpenStreetMap, so the rider always has a map.
 *   rider    { lat, lng, heading? }            the blue dot
 *   markers  [{ id, lat, lng, kind: 'pickup' | 'drop', label }]
 *   route    [[lat, lng], ...]                 road line (decoded polyline), always drawn in black
 *   follow   keep the view up to date          (the recentre button turns it back on after the map was dragged)
 * With markers the map always frames the whole trip (every pin, the rider and the road); without markers it stays on the rider.
 * A white edge sits under the black line so it stays readable on the dark map.
 * The map updates by message (no reload), so moving the dot every few seconds is cheap.
 */
// Shared by both engines. The padding is cut down on a small map, so the pins always keep room whatever the screen size is.
const FIT = `function fitPad(s,w,h){var p=s.pad||{},t=p.top||60,b=p.bottom||60,l=p.left||50,r=p.right||50;
  var ky=Math.min(1,h*0.6/(t+b)),kx=Math.min(1,w*0.4/(l+r));return{top:Math.round(t*ky),bottom:Math.round(b*ky),left:Math.round(l*kx),right:Math.round(r*kx)};}
function tripKey(s){return(s.markers||[]).map(function(m){return m.id+m.lat+m.lng}).join('|')+(s.pad?[s.pad.top,s.pad.bottom].join(','):'');}
function viewKey(s){return tripKey(s)+'#'+(s.route?s.route.length:0)+(s.rider?s.rider.lat.toFixed(3)+','+s.rider.lng.toFixed(3):'');}
function tripPoints(s){var p=(s.markers||[]).map(function(m){return[m.lat,m.lng]});if(s.rider)p.push([s.rider.lat,s.rider.lng]);return p.concat(s.route||[]);}
var last=null,resizing=null;
window.addEventListener('resize',function(){clearTimeout(resizing);resizing=setTimeout(function(){if(last){fitted='';window.resized();window.update(last);}},150);});`;
const CENTER = [22.7196, 75.8577];
const ROUTE_LINE = '#000000'; // the road line stays black whatever the admin's theme colour is (same as the user app)
const ROUTE_EDGE = '#FFFFFF';
const SHARED_CSS = `html,body,#m{height:100%;margin:0;background:#E5E9F0}`;
const POST = `function post(o){window.ReactNativeWebView&&window.ReactNativeWebView.postMessage(JSON.stringify(o));}`;

const LEAFLET_HTML = `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"/>
<style>${SHARED_CSS}.leaflet-control-attribution{font-size:9px}
.dark .leaflet-tile{filter:invert(1) hue-rotate(180deg) brightness(.95) contrast(.9)}
.me{width:18px;height:18px;border-radius:50%;background:#2563EB;border:3px solid #fff;box-shadow:0 0 0 6px rgba(37,99,235,.25)}
.pin{width:34px;height:34px;border-radius:50% 50% 50% 0;transform:rotate(-45deg);border:3px solid #fff;box-shadow:0 2px 8px rgba(0,0,0,.35);display:flex;align-items:center;justify-content:center}
.pin b{transform:rotate(45deg);color:#fff;font:700 13px sans-serif}</style></head>
<body><div id="m"></div>
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<script>
${POST}
var map=L.map('m',{zoomControl:false,attributionControl:true}).setView([${CENTER}],14);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{maxZoom:19,attribution:'&copy; OpenStreetMap'}).addTo(map);
var meMarker=null,pins={},line=null,edge=null,fitted='',trip='',follow=true;
${FIT}
window.resized=function(){map.invalidateSize();};
map.on('dragstart',function(){follow=false;post({t:'free'});});
window.setDark=function(d){document.body.className=d?'dark':'';};
window.update=function(s){
  try{
    follow=s.follow!==false&&follow;if(s.refollow){follow=true;fitted='';}
    last=Object.assign({},s,{refollow:false});
    if(s.rider){var ll=[s.rider.lat,s.rider.lng];
      if(!meMarker){meMarker=L.marker(ll,{icon:L.divIcon({className:'',html:'<div class="me"></div>',iconSize:[18,18],iconAnchor:[9,9]}),zIndexOffset:1000}).addTo(map);}else meMarker.setLatLng(ll);}
    var ids={};(s.markers||[]).forEach(function(m){ids[m.id]=1;var c=m.kind==='pickup'?s.pickupColor:s.dropColor;
      var ic=L.divIcon({className:'',html:'<div class="pin" style="background:'+c+'"><b>'+(m.kind==='pickup'?'P':'D')+'</b></div>',iconSize:[34,34],iconAnchor:[17,34]});
      if(pins[m.id]){pins[m.id].setLatLng([m.lat,m.lng]).setIcon(ic);}else{pins[m.id]=L.marker([m.lat,m.lng],{icon:ic}).addTo(map);}});
    Object.keys(pins).forEach(function(k){if(!ids[k]){map.removeLayer(pins[k]);delete pins[k];}});
    if(line){map.removeLayer(line);line=null;}
    if(edge){map.removeLayer(edge);edge=null;}
    if(s.route&&s.route.length>1){edge=L.polyline(s.route,{color:s.routeEdge,weight:s.routeDashed?8:9,opacity:1,dashArray:s.routeDashed?'8 10':null}).addTo(map);
      line=L.polyline(s.route,{color:s.routeColor||'#000000',weight:5,opacity:1,dashArray:s.routeDashed?'8 10':null}).addTo(map);}
    if(!(s.markers||[]).length){fitted='';trip='';
      if(follow&&s.rider){map.setView([s.rider.lat,s.rider.lng],map.getZoom()<15?16:map.getZoom());}}
    else{var key=viewKey(s),tk=tripKey(s);
      if(key!==fitted&&(follow||tk!==trip)){fitted=key;trip=tk;var pts=tripPoints(s),z=map.getSize(),p=fitPad(s,z.x,z.y);
        map.fitBounds(pts,{paddingTopLeft:[p.left,p.top],paddingBottomRight:[p.right,p.bottom],maxZoom:17});}}
  }catch(e){}
};
post({t:'ready',engine:'osm'});
</script></body></html>`;

const DARK_STYLE = [
  { elementType: 'geometry', stylers: [{ color: '#1d2433' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#9aa4b8' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#1d2433' }] },
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#2c3548' }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#3a4560' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0f1624' }] },
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
];

const googleHtml = key => `<!DOCTYPE html><html><head><meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no"/>
<style>${SHARED_CSS}</style></head>
<body><div id="m"></div>
<script>
${POST}
var DARK=${JSON.stringify(DARK_STYLE)};
var map,meMarker=null,pins={},line=null,edge=null,fitted='',trip='',follow=true;
${FIT}
window.resized=function(){};
window.gm_authFailure=function(){post({t:'keyfail'});};
function pinIcon(c,l){var svg='<svg xmlns="http://www.w3.org/2000/svg" width="40" height="52" viewBox="0 0 40 52"><path d="M20 50C20 50 4 32 4 20a16 16 0 0 1 32 0c0 12-16 30-16 30z" fill="'+c+'" stroke="#fff" stroke-width="3"/><text x="20" y="26" text-anchor="middle" font-family="sans-serif" font-weight="700" font-size="14" fill="#fff">'+l+'</text></svg>';
  return {url:'data:image/svg+xml;charset=UTF-8,'+encodeURIComponent(svg),scaledSize:new google.maps.Size(34,44),anchor:new google.maps.Point(17,44)};}
window.initMap=function(){
  map=new google.maps.Map(document.getElementById('m'),{center:{lat:${CENTER[0]},lng:${CENTER[1]}},zoom:14,disableDefaultUI:true,gestureHandling:'greedy',clickableIcons:false,keyboardShortcuts:false});
  map.addListener('dragstart',function(){follow=false;post({t:'free'});});
  post({t:'ready',engine:'google'});
};
window.setDark=function(d){if(map)map.setOptions({styles:d?DARK:null});};
window.update=function(s){
  try{
    if(!map)return;
    follow=s.follow!==false&&follow;if(s.refollow){follow=true;fitted='';}
    last=Object.assign({},s,{refollow:false});
    if(s.rider){var ll={lat:s.rider.lat,lng:s.rider.lng};
      if(!meMarker){meMarker=new google.maps.Marker({map:map,position:ll,zIndex:1000,clickable:false,icon:{path:google.maps.SymbolPath.CIRCLE,scale:9,fillColor:'#2563EB',fillOpacity:1,strokeColor:'#fff',strokeWeight:3}});}else meMarker.setPosition(ll);}
    var ids={};(s.markers||[]).forEach(function(m){ids[m.id]=1;var ic=pinIcon(m.kind==='pickup'?s.pickupColor:s.dropColor,m.kind==='pickup'?'P':'D');
      if(pins[m.id]){pins[m.id].setPosition({lat:m.lat,lng:m.lng});pins[m.id].setIcon(ic);}else{pins[m.id]=new google.maps.Marker({map:map,position:{lat:m.lat,lng:m.lng},icon:ic,clickable:false});}});
    Object.keys(pins).forEach(function(k){if(!ids[k]){pins[k].setMap(null);delete pins[k];}});
    if(line){line.setMap(null);line=null;}
    if(edge){edge.setMap(null);edge=null;}
    if(s.route&&s.route.length>1){var path=s.route.map(function(p){return{lat:p[0],lng:p[1]};});
      var o={path:path,map:map,strokeColor:s.routeColor||'#000000',strokeOpacity:1,strokeWeight:5,zIndex:2};
      var e={path:path,map:map,strokeColor:s.routeEdge,strokeOpacity:1,strokeWeight:9,zIndex:1};
      if(s.routeDashed){o.strokeOpacity=0;o.icons=[{icon:{path:'M 0,-1 0,1',strokeOpacity:1,strokeColor:s.routeColor||'#000000',scale:3},offset:'0',repeat:'16px'}];
        e.strokeOpacity=0;e.icons=[{icon:{path:'M 0,-1 0,1',strokeOpacity:1,strokeColor:s.routeEdge,strokeWeight:6,scale:3},offset:'0',repeat:'16px'}];}
      edge=new google.maps.Polyline(e);
      line=new google.maps.Polyline(o);}
    if(!(s.markers||[]).length){fitted='';trip='';
      if(follow&&s.rider){map.setCenter({lat:s.rider.lat,lng:s.rider.lng});if(map.getZoom()<15)map.setZoom(16);}}
    else{var key=viewKey(s),tk=tripKey(s);
      if(key!==fitted&&(follow||tk!==trip)){fitted=key;trip=tk;var b=new google.maps.LatLngBounds(),el=map.getDiv();
        tripPoints(s).forEach(function(q){b.extend({lat:q[0],lng:q[1]});});
        map.fitBounds(b,fitPad(s,el.offsetWidth,el.offsetHeight));google.maps.event.addListenerOnce(map,'idle',function(){if(map.getZoom()>17)map.setZoom(17);});}}
  }catch(e){}
};
</script>
<script async defer src="https://maps.googleapis.com/maps/api/js?key=${key}&callback=initMap&loading=async"></script>
</body></html>`;

const KEY_OK = /^[A-Za-z0-9_-]{20,80}$/;

/** `fitPadding` { top, bottom, left, right } (dp) keeps the pins clear of things drawn over the map (a header, a bottom sheet) when it zooms to fit them.
 *  `recenterBottom` lifts the "centre on me" button (a screen with a card over the map's bottom passes the card's height). */
export default function LiveMap({ rider, markers = [], route = [], routeDashed = false, follow = true, style, showRecenter = true, recenterBottom, fitPadding }) {
  const { colors, isDark } = useTheme();
  const { mapsApiKey } = useAppConfig();
  const ref = useRef(null);
  const [ready, setReady] = useState(false);
  const [failed, setFailed] = useState(false);
  const [free, setFree] = useState(false);
  const [rejectedKey, setRejectedKey] = useState('');
  const key = KEY_OK.test(mapsApiKey || '') && mapsApiKey !== rejectedKey ? mapsApiKey : '';
  const html = useMemo(() => (key ? googleHtml(key) : LEAFLET_HTML), [key]);

  // A different engine is a different page: wait for its "ready" again.
  useEffect(() => { setReady(false); setFailed(false); }, [html]);

  const state = useMemo(() => ({
    rider, markers, route, routeDashed, follow, pad: fitPadding,
    routeColor: ROUTE_LINE, routeEdge: ROUTE_EDGE, pickupColor: colors.food, dropColor: colors.success,
  }), [rider, markers, route, routeDashed, follow, fitPadding?.top, fitPadding?.bottom, fitPadding?.left, fitPadding?.right, colors.primary, colors.food, colors.success]); // eslint-disable-line react-hooks/exhaustive-deps

  const push = useCallback((extra = {}) => {
    if (!ready || !ref.current) return;
    ref.current.injectJavaScript(`window.setDark(${isDark});window.update(${JSON.stringify({ ...state, ...extra })});true;`);
  }, [ready, state, isDark]);

  useEffect(() => { push(); }, [push]);

  return (
    <View style={[{ overflow: 'hidden', backgroundColor: colors.borderLight }, style]}>
      <WebView
        key={key ? 'google' : 'osm'}
        ref={ref}
        originWhitelist={['*']}
        source={{ html, baseUrl: 'https://localhost' }}
        javaScriptEnabled
        domStorageEnabled
        scrollEnabled={false}
        onMessage={e => {
          try {
            const m = JSON.parse(e.nativeEvent.data);
            if (m.t === 'ready') setReady(true);
            if (m.t === 'free') setFree(true);
            if (m.t === 'keyfail') setRejectedKey(key); // Google refused the key: fall back to the free map
          } catch { /* ignore */ }
        }}
        onError={() => setFailed(true)}
        onHttpError={() => setFailed(true)}
        style={{ flex: 1, backgroundColor: 'transparent' }}
        nestedScrollEnabled
      />
      {!ready && !failed ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.borderLight }}>
          <ActivityIndicator color={colors.primary} />
          <AppText variant="small" color="textSecondary" style={{ marginTop: space.sm }}>Loading map…</AppText>
        </View>
      ) : null}
      {failed ? (
        <View style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.borderLight, padding: space.xl }}>
          <AppText variant="smallStrong" color="textSecondary" style={{ textAlign: 'center' }}>The map could not load. Check your connection. Navigation still works from the buttons below.</AppText>
        </View>
      ) : null}
      {showRecenter && free && rider ? (
        <Pressable
          accessibilityLabel={markers.length ? 'Show the whole trip' : 'Centre on my location'}
          onPress={() => { setFree(false); push({ refollow: true, follow: true }); }}
          style={[{ position: 'absolute', right: space.md, bottom: recenterBottom ?? space.md, width: 48, height: 48, borderRadius: radius.pill, backgroundColor: colors.cardBg, alignItems: 'center', justifyContent: 'center' }, shadows.float]}
        >
          <LocateFixed size={22} color={colors.primary} />
        </Pressable>
      ) : null}
    </View>
  );
}
