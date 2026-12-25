import { dataPageBaseStyle } from './dataPage'

/** Small, self-contained styles. A copied detail page keeps the same typography. */
export const dataSiteStyle = dataPageBaseStyle + `
:root{--muted:color-mix(in srgb,var(--ink) 82%,var(--paper));--line:color-mix(in srgb,var(--ink) 23%,var(--paper))}
body{padding-top:clamp(18px,3vw,42px);--page-width:1050px}
.band,.mast,nav{display:flex;align-items:center;justify-content:space-between;gap:1rem}
.band{padding-block:.55rem;border-top:3px solid currentColor;border-bottom:1px solid var(--line);font-size:.84rem;letter-spacing:.09em;font-weight:650;color:var(--accent)}
.mast{padding-block:clamp(1.25rem,4vw,3.2rem);margin:0}
.seal{width:clamp(84px,24vw,225px);flex-shrink:0;margin:0}
.intro{max-width:36em;margin-top:.72rem;color:var(--muted)}
h1,h2{font-family:var(--face)}
h1{font-size:clamp(2rem,6vw,4.7rem)}
a{text-decoration:none}
a:hover{text-decoration:underline;text-underline-offset:.22em}
.entry{position:relative;display:flex;align-items:flex-start;gap:clamp(.75rem,2vw,1.75rem);padding:clamp(1rem,2.4vw,2rem) .2rem;border-top:1px solid var(--line)}
.entry .num{font:italic clamp(1.22rem,2.4vw,1.68rem)/1.16 Georgia,serif;color:var(--accent)}
.entry>div{flex:1;min-width:0}
.entry h2{font-size:clamp(1.28rem,2.2vw,1.85rem)}
.entry a{color:inherit;display:block}
.entry a:after{content:" ↗";font:1.12rem system-ui;color:var(--accent)}
.entry a:before{content:"";position:absolute;inset:0}
.grid .entry{display:block;padding:1.3rem;border-top:3px solid var(--accent);background:color-mix(in srgb,var(--accent) 6%,var(--paper))}
.grid .num{display:block;margin-bottom:1rem}
.fields{display:flex;flex-wrap:wrap;gap:.42rem 1rem;margin-top:.6rem;color:var(--muted);font-size:.95rem}
.fields span{font:600 .83rem system-ui;color:var(--accent);margin-right:.48rem}
.fields p{white-space:pre-line;min-width:0}
.prose{width:100%;line-height:1.78}
.reading{max-width:44rem;margin:clamp(1rem,5vw,5rem) auto}
.reading h1{font-size:clamp(2.1rem,5vw,3.6rem);margin:2.4rem 0 1rem}
.reading .fields{margin-block:1.25rem 3rem}
.reading .prose{color:var(--ink);font:1.2rem/1.95 var(--face);margin-top:1rem}
.reading .prose span{display:block;margin-bottom:.35rem}
.reading nav{border-top:1px solid var(--line);padding-top:.8rem}
.reading a{font-weight:650;display:inline-block;padding-block:.65rem}
form{display:flex;align-items:center;flex-wrap:wrap;gap:.55rem;margin-bottom:1.15rem}
form input{flex:1 1 210px}
form output{margin-left:auto;font-weight:650}
form input,form select{background:var(--paper);color:var(--ink);border:1px solid var(--line)}
form input::placeholder{color:var(--muted)}
button{color:var(--paper);background:var(--accent)}
@media(max-width:620px){
  form input{flex-basis:100%;width:100%}
  form select{flex:1 1 auto;padding-inline:.4rem}
  .entry{gap:.72rem}
  form button{padding-inline:.7rem}
  .fields{gap:.4rem .82rem}
  .intro{font-size:.94rem}
}
`

// All source values are HTML-escaped attributes. No input or authored text is executable.
export const siteFilters = `<script>
const form=document.querySelector('form'), search=form.querySelector('input'), filters=[...form.querySelectorAll('select')]
const entries=document.querySelectorAll('.entry'), count=form.querySelector('output'), empty=document.querySelector('#empty')
function apply(){
  const term=(search?.value||'').trim().toLowerCase()
  let visible=0
  for(const row of entries){
    const match=(!term||row.dataset.query.toLowerCase().includes(term))&&
      filters.every((filter,i)=>!filter.value||filter.value===row.dataset['f'+i])
    row.hidden=!match
    if(match)visible++
  }
  count.textContent='共 '+visible+' 条'
  empty.hidden=visible>0
}
form.addEventListener('submit',e=>{e.preventDefault();apply()})
form.addEventListener('input',apply)
form.addEventListener('change',apply)
form.addEventListener('reset',()=>setTimeout(apply,0))
window.addEventListener('pageshow',apply)
apply()
</script>`
