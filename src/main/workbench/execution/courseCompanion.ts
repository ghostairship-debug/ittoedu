// Both characters use a 400-unit viewBox. The HTML export only needs one costume and its animations.
const eye = (x: number, y: number) => `
<g transform="translate(${x} ${y})">
  <g class="pal-blink" stroke-width="4">
    <ellipse rx="24" ry="28" fill="#fffdf7"/>
    <ellipse cx="4" cy="-1" rx="19" ry="24" fill="#392939" stroke="none"/>
    <path d="M-11 10 Q3 20 18 6 Q7 33 -11 10Z" fill="#b56a44" stroke="none"/>
    <circle cx="10" cy="-10" r="7.6" fill="white" stroke="none"/>
    <circle cx="-6" cy="3" r="3.6" fill="white" stroke="none"/>
  </g>
  <path class="pal-squint" d="M-17 4 Q0 -19 18 3" fill="none" stroke-width="8"/>
</g>`
const visor = (x: number, y: number) => `
<g transform="translate(${x} ${y}) rotate(-7)">
  <rect x="-52" y="-40" width="104" height="80" rx="32" fill="#ec7824"/>
  <rect x="-50" y="-40" width="100" height="73" rx="30" fill="#ffc539" stroke-width="4"/>
  <path d="M-39 -18 Q-34 -31 -18 -31 H6" stroke="#fff192" stroke-width="6" fill="none"/>
  <rect x="-36" y="-26" width="72" height="51" rx="20" fill="#388399" stroke-width="5"/>
  <rect x="-31" y="-19" width="62" height="40" rx="15" fill="#7fe3e9" stroke="none"/>
  <path d="M-30 -2 Q-29 -18 -17 -18 H5 L-25 13 Q-30 8 -30 -2 M-15 20 L19 -16 L25 -12 L-5 20Z" stroke="none" fill="#dcffff"/>
  <path d="M14 15 L24 5" stroke="#fff" stroke-width="5"/>
</g>`
const baseCss = `
.pal { display:block; overflow:visible; filter:drop-shadow(0 4px 0 #60382c24); }
.pal .pal-blink { transform-box:fill-box; transform-origin:center; animation:palBlink 4.6s infinite; }
.pal .pal-squint { display:none; }
[data-emotion="joy"] .pal .pal-blink { display:none; }
[data-emotion="joy"] .pal .pal-squint { display:block; }
@keyframes palBlink { 0%,43%,47%,100% {transform:scaleY(1)} 45% {transform:scaleY(.07)} }
`

function otter() {
  const html = `<svg class="pal" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="戴护目镜、拿放大镜的小水獭科学家">
<g stroke="#3b2935" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
  <!-- Jacket, folded lapels and neckerchief -->
  <path d="M85 266 Q96 246 129 231 L228 227 Q272 235 298 287 L323 307 Q327 343 279 352 L270 373 Q194 410 76 369 L74 341 Q25 305 85 266Z" fill="#fffefa"/>
  <path d="M85 265 Q131 315 243 265 L281 259 Q277 240 220 232 L130 231Z" fill="#b6dfeb" stroke="none"/>
  <path d="M78 335 Q101 325 112 309 L111 361 Q166 380 260 365 L261 342 L284 325 L303 341 Q286 350 274 350 L267 371 Q183 403 79 366Z" fill="#c8e8ee" stroke="none"/>
  <path d="M111 242 L178 364 L239 244Z" fill="#128994"/>
  <path d="M137 265 Q179 286 218 262 L183 333Z" fill="#ffd346" stroke-width="5"/>
  <path d="M114 238 L88 277 L125 282 L108 301 L179 364 L133 247 M232 237 L260 273 L227 281 L244 298 L179 364 L216 249" fill="#fff" stroke-width="5"/>
  <path d="M226 318 L223 290 Q228 284 236 289 L240 318" fill="#ff8e43" stroke-width="4"/>
  <path d="M216 315 L257 310 L260 338 Q245 354 220 345Z" fill="#fbfffe" stroke-width="4.5"/>
  <path d="M218 324 L257 320" stroke="#65c3cf" stroke-width="4"/>
  <circle cx="179" cy="375" r="4.4" fill="#21bbb8" stroke-width="3.5"/>
  <!-- Rounded head and ears -->
  <g class="pal-head">
    <circle cx="63" cy="84" r="40" fill="#b96a41"/>
    <circle cx="63" cy="84" r="24" fill="#693936" stroke-width="5"/>
    <circle cx="273" cy="66" r="39" fill="#b96a41"/>
    <circle cx="273" cy="66" r="23" fill="#693936" stroke-width="5"/>
    <path d="M38 136 Q46 51 143 39 Q145 26 136 16 Q155 14 166 29 Q174 13 191 10 Q188 26 198 31 Q288 33 306 114 C319 154 335 185 300 221 Q264 261 188 262 Q93 266 53 222 Q23 194 38 136Z" fill="#b9663d"/>
    <path d="M43 144 Q51 64 130 47 L215 42 Q288 54 303 122 Q325 186 274 218 Q190 265 98 225 Q33 198 43 144" fill="#d9874b" stroke="none"/>
    <path d="M59 143 Q59 123 73 112 M57 161 L57 157" stroke="#ffc482" stroke-width="8"/>
    <path d="M45 94 L95 75 L103 109 L39 128Z M261 64 L297 75 L309 105 L264 97Z" fill="#e67729" stroke-width="5"/>
    <path d="M48 105 L87 93" stroke="#ffcb42" stroke-width="6"/>
    <path d="M81 179 C84 138 112 109 150 114 Q178 115 194 129 C210 111 244 98 273 118 Q300 137 302 166 Q311 207 271 234 Q235 258 180 254 Q112 251 90 218 Q77 199 81 179" fill="#ffdfaf" stroke="none"/>
    <path d="M90 199 Q115 178 151 195 C183 171 222 165 256 187 Q287 176 301 194 C287 238 245 255 184 256 Q115 253 90 199Z" fill="#fff1d5" stroke="none"/>
    <path d="M114 131 Q127 121 138 123 M231 117 Q244 111 255 118" fill="none" stroke-width="6"/>
    ${eye(145,161)}${eye(244,154)}
    <g fill="#fa927e" stroke="none">
      <ellipse cx="106" cy="194" rx="21" ry="12"/>
      <ellipse cx="278" cy="183" rx="17" ry="11"/>
    </g>
    <path d="M98 194 L101 190 M110 195 L113 191 M270 185 L273 181 M280 184 L283 180" stroke="#ffd0b5" stroke-width="3.5"/>
    <path d="M181 210 Q209 218 234 202 Q230 241 209 240 Q190 240 181 210Z" fill="#6e3037" stroke-width="5"/>
    <path d="M194 228 Q204 216 224 224 Q210 248 194 228" stroke="none" fill="#ff837e"/>
    <path d="M205 193 L206 203 C197 218 173 217 167 205 M206 203 C219 216 241 210 244 199" fill="#fff1d5" stroke-width="5"/>
    <path d="M184 183 C182 172 225 168 225 179 C225 187 214 197 205 197 Q191 197 184 183Z" fill="#432d37" stroke-width="4"/>
    <path d="M194 182 Q199 179 205 179" stroke="#fbf0e2" stroke-width="4"/>
    <path d="M74 194 L20 183 M74 205 L28 216 M289 172 L325 155 M294 181 L330 177" stroke-width="5"/>
    <path d="M159 62 Q183 45 208 58 L205 82 Q187 73 165 88Z" fill="#ffac29" stroke-width="5"/>
    ${visor(127,75)}${visor(239,63)}
  </g>
  <!-- Open glove -->
  <g class="pal-wave">
    <path d="M57 354 Q36 337 42 308 L96 294 Q131 324 111 353 Q88 381 57 354Z" fill="white"/>
    <path d="M48 324 Q69 360 108 340 Q103 366 71 359 Q50 349 48 324Z" stroke="none" fill="#c0e6ec"/>
    <path d="M44 317 Q18 307 14 289 C10 276 21 268 34 280 L28 266 C23 246 43 238 53 261 L58 271 Q58 246 72 248 Q88 250 79 288 Q91 273 103 282 Q114 297 91 313 L80 321Z" fill="#2ccec4"/>
    <path d="M22 291 Q42 314 82 299 L99 288 Q104 297 81 315 L45 313Z" fill="#119b9e" stroke="none"/>
    <path d="M40 265 L44 274 M25 285 L28 288 M70 259 L69 264" fill="none" stroke="#affdef" stroke-width="5"/>
    <path d="M76 292 Q64 290 58 301" fill="none" stroke-width="4.5"/>
    <rect x="39" y="310" width="63" height="22" rx="9" fill="#16adae" stroke-width="5" transform="rotate(-16 70 321)"/>
  </g>
  <!-- Magnifying glass and gripping paw -->
  <g class="pal-lens">
    <path d="M274 302 Q290 284 312 301 Q333 323 303 342 Q273 361 257 339Z" fill="#fafefd"/>
    <path d="M302 306 L319 253 L342 260 L324 317Z" fill="#fc9040"/>
    <path d="M314 269 L319 253 L342 260 L336 278Z" fill="#ffcf47" stroke-width="5"/>
    <circle cx="337" cy="210" r="55" fill="#147e89"/>
    <circle cx="337" cy="206" r="52" fill="#39d5cb" stroke-width="5"/>
    <circle cx="337" cy="206" r="41" fill="#a1edfa" stroke-width="5"/>
    <path d="M301 215 Q296 187 322 173 Q338 166 351 172 L303 220Z M311 232 L364 181 L370 189 L319 239Z" fill="#e8ffff" stroke="none"/>
    <path d="M346 234 Q363 229 366 211 M321 184 L328 180" fill="none" stroke="#fff" stroke-width="6"/>
    <path d="M264 299 Q277 269 303 274 L334 285 Q356 297 336 310 Q344 326 323 328 Q320 345 287 334 L267 323Z" fill="#27cbc1"/>
    <path d="M276 318 L312 329 Q328 332 328 318 L338 314 Q338 324 321 324 Q319 341 289 330Z" fill="#0e999f" stroke="none"/>
    <path d="M333 309 L312 303 M323 326 L303 319" fill="none" stroke-width="5"/>
    <path d="M309 292 Q303 274 288 275 Q265 276 261 303 L278 317 Q282 300 294 303 Q311 309 309 292Z" fill="#32d6cb" stroke-width="5"/>
    <path d="M279 288 Q289 279 296 288 M320 288 L329 292" fill="none" stroke="#b4fff2" stroke-width="5"/>
    <path d="M249 316 Q248 300 263 294 L291 332 Q289 347 272 348Z" fill="#14a8a9" stroke-width="5"/>
  </g>
  <path d="M355 63 Q359 88 377 92 Q358 97 355 120 Q350 96 332 92 Q351 87 355 63Z" fill="#ffcf3b" stroke-width="5"/>
  <path d="M18 121 L18 142 M8 132 H28" stroke="#ffba28" stroke-width="8"/>
</g>
</svg>`
  const css = `
.pal .pal-lens { transform-origin:270px 329px; animation:palLook 3.7s ease-in-out infinite; }
.pal .pal-wave { transform-origin:88px 339px; }
.pal .pal-head { transform-origin:172px 229px; transition:transform .28s ease; }
[data-emotion="joy"] .pal .pal-wave { animation:palHi .62s ease-in-out infinite alternate; }
[data-emotion="joy"] .pal .pal-head { transform:rotate(-4deg) translateY(-2px); }
[data-emotion="think"] .pal .pal-head { transform:rotate(5deg); }
[data-emotion="think"] .pal .pal-lens { animation:palStudy 2s ease-in-out infinite alternate; }
@keyframes palLook { 0%,60%,100% {transform:rotate(0)} 20% {transform:rotate(-6deg)} 39% {transform:rotate(2deg)} }
@keyframes palHi { from {transform:translate(0px,-8px) rotate(-8deg)} to {transform:translate(4px,-21px) rotate(18deg)} }
@keyframes palStudy { from {transform:translate(-5px,-6px) rotate(-3deg)} to {transform:translate(-9px,-14px) rotate(-6deg)} }
@media (prefers-reduced-motion:reduce) {
  .pal .pal-blink, .pal .pal-lens, .pal .pal-wave, .pal .pal-head { animation:none!important; transition:none; }
  [data-emotion="joy"] .pal .pal-wave { transform:translate(4px,-18px) rotate(13deg); }
  [data-emotion="think"] .pal .pal-lens { transform:translate(-7px,-9px) rotate(-4deg); }
}
`
  return { html, css: baseCss + css }
}

function rabbit() {
  const html = `<svg class="pal" viewBox="0 0 400 400" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="戴彩色贝雷帽、穿红色背带裤的小兔老师">
<g stroke="#3b2935" stroke-width="7" stroke-linecap="round" stroke-linejoin="round">
  <!-- Striped shirt and dungarees -->
  <path d="M80 362 Q33 367 39 326 Q43 293 117 256 L251 254 Q320 273 323 330 Q312 360 272 353 L265 376 Q165 410 80 362Z" fill="#ffcf48"/>
  <path d="M47 312 Q54 306 58 303 L103 325 L97 340Z M262 310 L298 291 L308 304 L262 330Z M122 294 H226 V307 H122Z" stroke="none" fill="#fff3bf"/>
  <path d="M93 370 L94 322 L84 274 L118 265 L137 318 Q181 324 218 316 L226 265 L259 270 L255 315 L273 318 L267 375 Q184 408 93 370Z" fill="#ed404d"/>
  <path d="M103 348 Q156 379 265 353 L264 372 Q179 402 99 368Z" fill="#c92d45" stroke="none"/>
  <path d="M145 338 H215 V367 Q183 390 145 366Z" fill="#ff655d" stroke-width="5"/>
  <path d="M155 348 H206" fill="none" stroke-width="4" stroke="#ffdc95" stroke-dasharray="5 8"/>
  <g stroke-width="5" fill="#ffcd3f">
    <circle cx="119" cy="323" r="13"/>
    <circle cx="237" cy="319" r="13"/>
  </g>
  <path d="M115 319 L117 317 M233 315 L235 313" stroke="#fff8bd" stroke-width="5"/>
  <g class="pal-rabbit">
    <!-- Soft ears -->
    <g class="pal-ears" fill="#fff9e8">
      <path d="M91 154 C24 119 -10 40 22 21 Q63 -8 131 107Z"/>
      <path d="M226 105 C241 31 282 -10 313 17 C349 47 312 120 265 156Z"/>
      <path d="M87 128 C42 99 16 55 31 42 Q48 26 105 107Z M245 112 Q277 21 299 36 Q321 56 262 131Z" fill="#ff9b9b" stroke="none"/>
      <path d="M30 62 Q30 36 46 42 M277 46 Q292 26 300 43" fill="none" stroke="#ffcebe" stroke-width="7"/>
    </g>
    <path d="M56 188 Q59 97 161 89 Q269 76 299 169 C333 200 308 258 259 269 Q194 291 116 277 C45 265 21 225 56 188Z" fill="#ffe4c4"/>
    <path d="M62 187 Q66 103 163 95 Q267 82 294 171 Q319 201 296 231 Q262 268 178 267 Q80 266 53 224 Q46 202 62 187Z" fill="#fff9ea" stroke="none"/>
    <path d="M65 190 Q63 163 85 143 M60 205 L59 208" fill="none" stroke="#fff" stroke-width="8"/>
    <path d="M112 169 Q124 160 135 163 M225 154 Q237 149 247 157" fill="none" stroke-width="5"/>
    ${eye(133,199)}${eye(234,193)}
    <path d="M111 184 L102 177 M254 177 L263 168" stroke-width="6"/>
    <g fill="#ff9d91" stroke="none">
      <ellipse cx="91" cy="229" rx="24" ry="14"/>
      <ellipse cx="276" cy="218" rx="22" ry="13"/>
    </g>
    <path d="M80 230 L83 224 M92 231 L95 225 M268 219 L271 213 M279 219 L282 213" stroke="#ffd5c0" stroke-width="4.5"/>
    <path d="M173 230 Q193 237 214 227 Q214 259 196 258 Q177 258 173 230Z" fill="#7b3340" stroke-width="5"/>
    <path d="M184 250 Q194 237 207 247 Q196 262 184 250Z" stroke="none" fill="#ff8389"/>
    <path d="M191 217 L192 224 Q181 241 164 226 M192 224 Q210 238 221 222" fill="#fff9ea" stroke-width="5.5"/>
    <path d="M179 213 C175 203 205 201 204 210 Q195 227 179 213Z" fill="#f9817d" stroke-width="4.5"/>
    <!-- A three-colour wool beret -->
    <g transform="rotate(-11 150 100)">
      <path d="M147 56 Q144 31 133 24 Q138 10 152 18 Q163 33 160 53Z" fill="#ff6469"/>
      <path d="M50 112 C11 87 74 45 144 42 C204 38 297 72 259 108 Q209 136 50 112Z" fill="#fb585d"/>
      <path d="M94 109 Q93 64 144 42 Q204 40 226 108Z" fill="#ffcb40" stroke-width="5"/>
      <path d="M219 109 Q213 60 159 43 Q219 42 255 70 Q288 97 248 112Z" fill="#36c9c0" stroke-width="5"/>
      <path d="M63 109 Q153 94 250 105 L242 124 Q154 118 77 135Z" fill="#e94450"/>
      <path d="M62 88 Q68 77 86 71 M116 84 Q119 74 133 65 M216 62 L228 68" stroke="#fff6c1" stroke-width="7" fill="none"/>
      <path d="M105 114 Q161 106 207 111" stroke="#ffb083" stroke-width="4" fill="none" stroke-dasharray="6 9"/>
    </g>
  </g>
  <!-- Paw on the bib -->
  <g class="pal-paw">
    <path d="M56 306 Q35 277 53 270 Q58 250 75 257 Q86 244 99 257 Q119 251 119 275 C131 274 138 288 125 302 Q111 325 88 324Z" fill="#fff9ea"/>
    <path d="M54 272 L61 282 M76 259 L81 274 M100 259 L102 272 M117 277 Q100 276 100 294" fill="none" stroke-width="5"/>
    <path d="M45 300 Q53 290 68 302 L104 320 Q106 334 89 342 L46 322Z" fill="#ffbf36" stroke-width="6"/>
    <path d="M60 307 L86 321" fill="none" stroke="#fff4b6" stroke-width="6"/>
  </g>
  <!-- An oversized pencil -->
  <g class="pal-pencil">
    <g transform="rotate(19 313 302)" stroke-width="6">
      <path d="M291 294 V180 L313 127 L335 180 V294Z" fill="#ffca39"/>
      <path d="M319 286 V181 H332 V286Z" fill="#fa8031" stroke="none"/>
      <path d="M302 199 V258" stroke="#fff7a3" stroke-width="6"/>
      <path d="M291 180 L313 127 L335 180 L323 187 L313 179 L302 188Z" fill="#ffd9af"/>
      <path d="M313 128 L322 150 L304 150Z" fill="#493842"/>
      <rect x="292" y="326" rx="12" width="42" height="45" fill="#fb7272"/>
      <rect x="289" y="329" rx="6" width="48" height="18" fill="#51c9c0"/>
    </g>
    <path d="M264 303 Q269 275 283 273 Q285 250 309 256 L340 268 Q354 276 346 289 Q355 304 342 312 Q342 327 325 328 Q311 354 275 332 Q261 324 264 303Z" fill="#fff9ea"/>
    <path d="M269 313 Q282 337 320 328 Q304 345 278 330Z" fill="#ffdeba" stroke="none"/>
    <path d="M345 290 L322 282 M342 311 L317 303 M325 328 L310 321 M284 274 Q311 276 307 292 Q302 303 283 294" fill="none" stroke-width="5"/>
  </g>
  <path d="M361 37 Q364 58 381 61 Q364 65 361 86 Q356 65 340 61 Q357 57 361 37Z" fill="#ffca32" stroke-width="5"/>
  <path d="M22 148 V172 M10 160 H34" stroke="#36bfb4" stroke-width="8"/>
</g>
</svg>`
  const css = `
.pal .pal-rabbit { transform-origin:185px 257px; transition:transform .3s ease; }
.pal .pal-ears { transform-origin:176px 128px; animation:palEars 4s ease-in-out infinite; }
.pal .pal-pencil { transform-origin:275px 324px; animation:palCount 3.4s ease-in-out infinite; }
.pal .pal-paw { transform-origin:62px 323px; transition:transform .3s ease; }
[data-emotion="joy"] .pal .pal-paw { animation:palCheer .48s ease-in-out infinite alternate; }
[data-emotion="joy"] .pal .pal-ears { animation:palEars .84s ease-in-out infinite; }
[data-emotion="joy"] .pal .pal-pencil { animation:palCount 1s ease-in-out infinite; }
[data-emotion="think"] .pal .pal-rabbit { transform:translate(12px,7px) rotate(-3deg); }
[data-emotion="think"] .pal .pal-paw { transform:translate(49px,-5px) rotate(33deg); }
[data-emotion="think"] .pal .pal-pencil { animation:none; transform:rotate(-7deg); }
@keyframes palEars { 0%,55%,100% {transform:scaleY(1)} 71% {transform:scaleY(.89)} 85% {transform:scaleY(1.015)} }
@keyframes palCount { 0%,57%,100% {transform:rotate(0)} 15%,43% {transform:rotate(-6deg)} 30% {transform:rotate(2deg)} }
@keyframes palCheer { from {transform:translateY(-5px) rotate(-8deg)} to {transform:translateY(-18px) rotate(-19deg)} }
@media (prefers-reduced-motion:reduce) {
  .pal .pal-blink, .pal .pal-ears, .pal .pal-pencil, .pal .pal-paw, .pal .pal-rabbit { animation:none!important; transition:none; }
  [data-emotion="joy"] .pal .pal-paw { transform:translateY(-14px) rotate(-15deg); }
}
`
  return { html, css: baseCss + css }
}

export function companion(kind: 'otter' | 'rabbit'): { html: string; css: string } {
  return kind === 'rabbit' ? rabbit() : otter()
}
