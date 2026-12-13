// Fixture helper: a minimal react-select / autocomplete imitation. Options come from data-options.
// When the input sits in a .select__control the choice is shown in .select__single-value (Greenhouse);
// otherwise the input value is set (Ashby, Gem). With data-search the menu stays empty until something is
// typed, like a live location search.
document.querySelectorAll('input[role=combobox][data-options]').forEach(inp=>{
 const opts=JSON.parse(inp.dataset.options);const ctl=inp.closest('.select__control')||inp.parentElement;const sv=ctl.querySelector('.select__single-value');
 let menu=null;
 const close=()=>{if(menu)menu.remove();menu=null;inp.setAttribute('aria-expanded','false');};
 const open=()=>{close();const q=inp.value.toLowerCase();if('search' in inp.dataset&&!q)return;menu=document.createElement('div');menu.setAttribute('role','listbox');
  opts.filter(o=>!q||o.toLowerCase().includes(q)).forEach((o,i)=>{const d=document.createElement('div');d.setAttribute('role','option');d.id=`react-select-${inp.id||'x'}-option-${i}`;d.textContent=o;
   d.addEventListener('mousedown',e=>{e.preventDefault();if(sv){sv.textContent=o;inp.value='';}else inp.value=o;inp.dataset.chosen=o;close();});menu.appendChild(d);});
  ctl.after(menu);inp.setAttribute('aria-expanded','true');};
 inp.addEventListener('click',open);inp.addEventListener('input',open);
 inp.addEventListener('keydown',e=>{if(e.key==='Escape')close();});
 inp.addEventListener('blur',()=>setTimeout(close,150));
});
// Record a submission so tests can assert what the engine sent.
window.recordSubmission=async(name,extra={})=>{
 const data={};
 document.querySelectorAll('input,select,textarea').forEach(e=>{
  const k=e.name||e.id;if(!k||e.type==='file')return;
  if(e.type==='radio'||e.type==='checkbox'){if(e.checked){const v=e.value&&e.value!=='on'?e.value:e.id;data[k]=data[k]?[].concat(data[k],v):v;}return;}
  if(e.tagName==='SELECT'){data[k]=e.options[e.selectedIndex]?.textContent||'';return;}
  data[k]=e.value;
 });
 document.querySelectorAll('.select__single-value').forEach(e=>{const i=e.closest('.select__control')?.querySelector('input');if(i)data[i.id]=e.textContent;});
 document.querySelectorAll('input[data-chosen]').forEach(i=>{data[i.id||i.name]=i.dataset.chosen;});
 await fetch('/record/'+name,{method:'POST',body:JSON.stringify({...data,...extra})});
};
