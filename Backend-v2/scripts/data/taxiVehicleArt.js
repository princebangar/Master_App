/**
 * Side-view illustrations of the four ride types (facing right, transparent background, 480 x 300), used as the vehicle
 * pictures in the passenger app until the admin uploads their own from the panel. They follow what Indian ride apps show:
 * a green-and-yellow auto rickshaw, a white commuter bike with a yellow stripe, and white cabs.
 */
const wheel = (cx, cy, r) => `
  <circle cx="${cx}" cy="${cy}" r="${r}" fill="#1b1d22"/>
  <circle cx="${cx}" cy="${cy}" r="${Math.round(r * 0.66)}" fill="#d5d9e0"/>
  <circle cx="${cx}" cy="${cy}" r="${Math.round(r * 0.5)}" fill="#9aa2b1"/>
  <g stroke="#6f7787" stroke-width="3" stroke-linecap="round">
    <path d="M${cx} ${cy - Math.round(r * 0.5)} L${cx} ${cy + Math.round(r * 0.5)}"/>
    <path d="M${cx - Math.round(r * 0.5)} ${cy} L${cx + Math.round(r * 0.5)} ${cy}"/>
    <path d="M${cx - Math.round(r * 0.35)} ${cy - Math.round(r * 0.35)} L${cx + Math.round(r * 0.35)} ${cy + Math.round(r * 0.35)}"/>
    <path d="M${cx + Math.round(r * 0.35)} ${cy - Math.round(r * 0.35)} L${cx - Math.round(r * 0.35)} ${cy + Math.round(r * 0.35)}"/>
  </g>
  <circle cx="${cx}" cy="${cy}" r="${Math.round(r * 0.16)}" fill="#1b1d22"/>`;

const shadow = (cx, cy, rx) => `<ellipse cx="${cx}" cy="${cy}" rx="${rx}" ry="9" fill="#000" opacity="0.16"/>`;

const svg = (body, top = 0) => `<svg xmlns="http://www.w3.org/2000/svg" width="960" height="600" viewBox="0 ${top} 480 300">${body}</svg>`;

const GLASS = `<linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#bfe0f7"/><stop offset="1" stop-color="#6fa3cf"/></linearGradient>`;

/** Sedan: long boot, three-box shape, pearl white with silver trim. */
const sedan = svg(`
  <defs>
    <linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="0.6" stop-color="#eef1f5"/><stop offset="1" stop-color="#c9d0da"/></linearGradient>
    ${GLASS}
  </defs>
  ${shadow(240, 254, 192)}
  <path d="M36 208 C36 188 48 180 72 176 L126 170 C148 136 184 112 234 110 L292 110 C326 112 350 136 372 164 L420 172 C438 176 448 188 448 208 L448 228 L36 228 Z" fill="url(#b)" stroke="#aeb7c6" stroke-width="2"/>
  <path d="M150 168 C168 142 192 124 232 122 L286 122 C314 124 334 142 350 166 Z" fill="url(#g)"/>
  <path d="M236 122 L236 166 M150 168 L350 166" stroke="#c9d0da" stroke-width="5" fill="none"/>
  <path d="M58 200 L432 200" stroke="#9aa5b5" stroke-opacity="0.55" stroke-width="3"/>
  <rect x="270" y="180" width="26" height="5" rx="2.5" fill="#8d97a8"/>
  <path d="M426 180 L448 186 L448 200 L426 198 Z" fill="#fff3b0"/>
  <path d="M36 186 L50 184 L50 200 L36 202 Z" fill="#e5484d"/>
  <rect x="36" y="216" width="412" height="10" rx="4" fill="#8f98a8"/>
  <path d="M90 228 C90 200 142 200 142 228 Z M338 228 C338 200 390 200 390 228 Z" fill="#aab2bf"/>
  ${wheel(116, 230, 36)}
  ${wheel(364, 230, 36)}`);

/** Hatchback: short, tall rear, white. */
const hatch = svg(`
  <defs>
    <linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="0.6" stop-color="#f1f3f7"/><stop offset="1" stop-color="#cfd5de"/></linearGradient>
    ${GLASS}
  </defs>
  ${shadow(240, 254, 172)}
  <path d="M52 208 C52 186 62 178 86 174 L118 170 C122 138 140 112 178 110 L262 110 C294 112 316 134 332 162 L394 172 C414 176 424 188 424 208 L424 228 L52 228 Z" fill="url(#b)" stroke="#aeb7c6" stroke-width="2"/>
  <path d="M130 168 C134 144 150 124 180 122 L260 122 C284 124 300 142 314 164 Z" fill="url(#g)"/>
  <path d="M222 122 L222 165" stroke="#cfd5de" stroke-width="5" fill="none"/>
  <path d="M72 200 L406 200" stroke="#9aa5b5" stroke-opacity="0.55" stroke-width="3"/>
  <rect x="252" y="180" width="24" height="5" rx="2.5" fill="#8d97a8"/>
  <path d="M400 180 L424 186 L424 200 L400 198 Z" fill="#fff3b0"/>
  <path d="M52 186 L66 184 L66 200 L52 202 Z" fill="#e5484d"/>
  <rect x="52" y="216" width="372" height="10" rx="4" fill="#8f98a8"/>
  <path d="M88 228 C88 202 138 202 138 228 Z M316 228 C316 202 366 202 366 228 Z" fill="#aab2bf"/>
  ${wheel(122, 230, 34)}
  ${wheel(350, 230, 34)}`);

/** Auto rickshaw: green body, yellow top band and front, black dome roof, open sides. */
const auto = svg(`
  <defs>
    <linearGradient id="gr" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#2faa5b"/><stop offset="1" stop-color="#157a3d"/></linearGradient>
    <linearGradient id="y" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffd83a"/><stop offset="1" stop-color="#f0b400"/></linearGradient>
    ${GLASS}
  </defs>
  ${shadow(240, 256, 168)}
  <path d="M74 112 C74 88 92 74 118 74 L262 74 C288 74 304 86 314 104 L318 112 Z" fill="#1f2430"/>
  <path d="M74 112 L318 112 L318 120 L74 120 Z" fill="url(#y)"/>
  <path d="M96 120 L96 196 L310 196 L310 120 Z" fill="#2a3142"/>
  <path d="M108 152 L298 152 L298 190 L108 190 Z" fill="#157a3d"/>
  <path d="M108 152 L298 152 L298 162 L108 162 Z" fill="#0f5e2e"/>
  <path d="M82 120 L82 196 M96 120 L96 196" stroke="#1f2430" stroke-width="8"/>
  <path d="M312 112 L346 162 L316 162 Z" fill="url(#g)"/>
  <path d="M312 110 L350 166" stroke="#1f2430" stroke-width="8" stroke-linecap="round"/>
  <path d="M76 196 L332 196 L352 164 L368 172 C392 180 406 194 406 212 L406 230 L76 230 Z" fill="url(#gr)"/>
  <path d="M76 214 L406 214 L406 230 L76 230 Z" fill="url(#y)"/>
  <path d="M368 172 C392 180 406 194 406 212 L370 212 L352 164 Z" fill="url(#y)"/>
  <ellipse cx="398" cy="198" rx="9" ry="12" fill="#fff6c9" stroke="#8a6500" stroke-width="3"/>
  <path d="M76 202 L76 218 L88 218 L88 202 Z" fill="#e5484d"/>
  <path d="M108 230 C108 198 190 198 190 230 Z" fill="#0f5e2e"/>
  <path d="M336 230 C336 204 394 204 394 230 Z" fill="#0f5e2e"/>
  ${wheel(150, 236, 30)}
  ${wheel(366, 238, 27)}`);

/** Motorbike: white commuter bike with a yellow stripe and a black seat. */
const bike = svg(`
  <defs>
    <linearGradient id="b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#d7dce5"/></linearGradient>
  </defs>
  ${shadow(236, 282, 182)}
  <path d="M110 258 L200 232" stroke="#1b1d22" stroke-width="10" stroke-linecap="round"/>
  <path d="M360 258 L334 138" stroke="#9aa2b1" stroke-width="10" stroke-linecap="round"/>
  <path d="M334 138 L318 126" stroke="#1b1d22" stroke-width="10" stroke-linecap="round"/>
  <path d="M322 232 C336 206 384 206 398 232" stroke="#f0b400" stroke-width="9" fill="none" stroke-linecap="round"/>
  <path d="M70 218 C80 186 124 186 156 206" stroke="#f0b400" stroke-width="9" fill="none" stroke-linecap="round"/>
  <rect x="206" y="190" width="108" height="48" rx="12" fill="#4a5160"/>
  <circle cx="262" cy="216" r="15" fill="#9aa2b1"/><circle cx="262" cy="216" r="6" fill="#4a5160"/>
  <path d="M130 244 L252 250 L256 238 L134 232 Z" fill="#b6bdca"/>
  <path d="M198 166 C220 144 292 144 322 168 L314 192 L206 192 Z" fill="url(#b)" stroke="#aeb7c6" stroke-width="2"/>
  <path d="M206 170 C226 152 288 152 316 172 L312 182 C284 164 232 164 208 180 Z" fill="#f0b400"/>
  <path d="M112 184 C112 172 136 168 164 170 L206 172 L208 192 L124 198 C116 196 112 192 112 184 Z" fill="#1b1d22"/>
  <path d="M92 176 L122 170 L124 192 L94 198 Z" fill="url(#b)" stroke="#aeb7c6" stroke-width="2"/>
  <ellipse cx="356" cy="164" rx="15" ry="17" fill="#fff6c9" stroke="#1b1d22" stroke-width="4"/>
  <path d="M312 130 L338 124" stroke="#1b1d22" stroke-width="9" stroke-linecap="round"/>
  ${wheel(110, 258, 44)}
  ${wheel(360, 258, 44)}`, 20);

export const TAXI_VEHICLE_ART = { bike, auto, hatch, sedan };
