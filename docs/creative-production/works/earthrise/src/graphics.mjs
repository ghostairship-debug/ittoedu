const vector = (width, height, markup) =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${markup}</svg>`;

export const graphics = {
  openingShade: vector(1600, 900, `
    <defs>
      <linearGradient id="silhouette"><stop stop-color="#05070c"/><stop offset=".38" stop-color="#05070c" stop-opacity=".94"/><stop offset="1" stop-color="#080c14" stop-opacity=".37"/></linearGradient>
      <linearGradient id="stage" x2="0" y2="1"><stop stop-color="#0c0f17"/><stop offset=".48" stop-color="#070910" stop-opacity="0"/><stop offset="1" stop-color="#05070c" stop-opacity=".88"/></linearGradient>
    </defs>
    <path fill="url(#silhouette)" d="M0 0h1600v900H0z"/>
    <path fill="url(#stage)" d="M0 0h1600v900H0z"/>
    <path d="M649 155h920 M649 700h920" stroke="#9aa7b9" stroke-opacity=".17"/>
  `),
  openingReticle: vector(864, 486, `
    <rect x=".5" y=".5" width="863" height="485" rx="2" fill="none" stroke="#677383" stroke-opacity=".8"/>
    <path d="M0 25V0h25M839 0h25v25M0 461v25h25m814 0h25v-25" stroke="#ffc57c" stroke-width="2" fill="none"/>
    <path d="M420 243h24m-12-12v24" stroke="#d9dce3" stroke-opacity=".46"/>
    <path d="M82 29H223M641 29h140M38 407v28m788-28v28" stroke="#c5cbd2" stroke-opacity=".5" stroke-dasharray="2 8"/>
  `),
  orbitShade: vector(1600, 900, `
    <defs><radialGradient id="table"><stop stop-color="#1a2a3c"/><stop offset="1" stop-color="#0d1119"/></radialGradient></defs>
    <rect width="1600" height="900" fill="url(#table)"/>
    <path d="M594 130v610" stroke="#79889b" stroke-opacity=".22"/>
  `),
  filmBorder: vector(1600, 900, `
    <rect x="1" y="1" width="1598" height="898" fill="none" stroke="#afb6c2" stroke-opacity=".52" stroke-width="2"/>
    <path d="M0 34V0h34M1566 0h34v34M0 866v34h34m1532 0h34v-34" stroke="#ffcd8c" stroke-width="3" fill="none"/>
  `),
  shutter: vector(1600, 900, `
    <g fill="none" stroke="#ffe0a8" stroke-opacity=".7" stroke-width="2">
      <path d="M382 39h-30v30m853-30h30v30M352 832v30h30m853-30v30h-30"/>
    </g>
  `),
  lunarMarks: vector(981, 485, `
    <path d="M0 0h981v485H0z" fill="none" stroke="#d6dce5" stroke-opacity=".6"/>
    <circle cx="529" cy="150" r="31" fill="none" stroke="#2a1804" stroke-opacity=".8" stroke-width="6"/>
    <circle cx="529" cy="150" r="31" fill="none" stroke="#ffd184" stroke-width="3"/>
    <path d="M559 148l47-46h181" stroke="#ffd184" stroke-width="2.3" fill="none"/>
    <circle cx="787" cy="102" r="4" fill="#ffd184"/>
  `),
  endingShade: vector(1600, 900, `
    <defs><linearGradient id="essay"><stop offset=".27" stop-color="#080a0d"/><stop offset=".47" stop-color="#080a0d" stop-opacity="0"/></linearGradient></defs>
    <rect width="1600" height="900" fill="url(#essay)"/>
    <path d="M80 120h472m-472 583h386" stroke="#716659" stroke-opacity=".6"/>
  `),
};
