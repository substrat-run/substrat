// The homepage's contours, reveals and the "today / in a year" stage, from the approved design.
(function(){
  const NS='http://www.w3.org/2000/svg';
  const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const TONES={
    light:{line:'#D9CDB4',accent:'#2F5D50',w:1},
    dark:{line:'#313C4C',accent:'#56766C',w:1},
    green:{line:'rgba(255,255,255,.12)',accent:'rgba(255,255,255,.32)',w:1}
  };
  const META={
    sv:{title:'Substrat: verksamhetssystem byggda för att hålla, gjorda för att ändras',
        desc:'Beskriv hur ni jobbar, så har ni en första version i dag. När ni ändrar er, ändras systemet med er, och allt ni redan har gjort finns kvar. BankID, Fortnox och uppgifter lagrade i EU.',
        today:'Samma system, samma historik.',year:'Vuxit med er. Samma uppgifter, samma historik.'},
    en:{title:'Substrat: business software built to last, made to change',
        desc:"Describe how you work and have a first version today. When your business changes, the system changes with it, and everything you've already done stays put. Hosted in the EU, GDPR built in.",
        today:'Same system, same history.',year:'Grown with you. Same data, same history.'}
  };
  function rng(s){return()=>{s|=0;s=s+0x6D2B79F5|0;let t=Math.imul(s^s>>>15,1|s);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}
  function harm(seed){const R=rng(seed);return[{f:2,a:.085,p:R()*6.28},{f:3,a:.055,p:R()*6.28},{f:5,a:.028,p:R()*6.28},{f:7,a:.012,p:R()*6.28}]}
  function ring(cx,cy,r,h,i){let d='';const n=180;for(let k=0;k<=n;k++){const a=k/n*Math.PI*2;let m=1;for(const q of h)m+=q.a*(.55+i*.045)*Math.sin(q.f*a+q.p+i*.035);const x=cx+r*m*Math.cos(a),y=cy+r*m*Math.sin(a)*.86;d+=(k?'L':'M')+x.toFixed(1)+' '+y.toFixed(1)}return d+'Z'}
  function draw(svg,o){
    const w=svg.clientWidth,h=svg.clientHeight;if(!w||!h)return[];
    svg.setAttribute('viewBox',`0 0 ${w} ${h}`);svg.innerHTML='';
    const t=TONES[o.tone||'light'],hm=harm(o.seed),cx=o.cx*w,cy=o.cy*h,out=[];
    const total=o.count+(o.extra||0);
    for(let i=1;i<=total;i++){
      const p=document.createElementNS(NS,'path');
      p.setAttribute('d',ring(cx+i*2.2,cy-i*1.2,10+i*o.step,hm,i));
      const isExtra=i>o.count, isEdge=(i===o.count);
      p.setAttribute('stroke',isEdge&&!o.extra?t.accent:t.line);
      p.setAttribute('stroke-width',isEdge&&!o.extra?1.6:t.w);
      if(isExtra){p.classList.add('yl');if(i===total){p.setAttribute('stroke',t.accent);p.setAttribute('stroke-width',1.7)}}
      if(isEdge&&o.extra)p.classList.add('edge');
      svg.appendChild(p);out.push(p);
    }
    return out;
  }
  function grow(s,instant){const p=s.querySelector('path:last-child');if(!p)return;const L=p.getTotalLength();
    if(instant||reduce){p.style.strokeDasharray='';p.style.strokeDashoffset='';return}
    p.style.transition='none';p.style.strokeDasharray=L;p.style.strokeDashoffset=L;p.getBoundingClientRect();
    p.style.transition='stroke-dashoffset 2.4s cubic-bezier(.4,.1,.2,1)';p.style.strokeDashoffset=0;s.dataset.grown='1'}

  // reveal + growth on view (shared across both languages)
  const io=new IntersectionObserver(es=>{es.forEach(e=>{if(!e.isIntersecting)return;const t=e.target;
    if(t.matches('svg.contours'))grow(t);else t.classList.add('in');io.unobserve(t)})},{threshold:0,rootMargin:'0px 0px -6% 0px'});

  // one page per language, each with its own hero and contours
  function setupRoot(root,lang){
    const secSvgs=[...root.querySelectorAll('svg.contours[data-seed]')];
    const stage=root.querySelector('.stage'),hsvg=root.querySelector('.hero-contours');
    const seg=root.querySelector('.seg'),app=root.querySelector('.app'),note=root.querySelector('.stage-note'),nAll=root.querySelector('.n-all-nav');
    let touched=false,started=false;
    function drawAll(){secSvgs.forEach(s=>{const d=s.dataset;draw(s,{seed:+d.seed,cx:+d.cx,cy:+d.cy,count:+d.count,step:+d.step,tone:d.tone||'light'});
      const p=s.querySelector('path:last-child');
      if(s.dataset.grown||reduce)grow(s,true);else if(p){const L=p.getTotalLength();p.style.strokeDasharray=L;p.style.strokeDashoffset=L}})}
    function syncHero(instant){
      const extras=[...hsvg.querySelectorAll('.yl')],edge=hsvg.querySelector('.edge'),year=stage.dataset.state==='year';
      if(edge){edge.setAttribute('stroke',year?TONES.light.line:TONES.light.accent);edge.setAttribute('stroke-width',year?1:1.6)}
      extras.forEach((p,i)=>{const L=p.getTotalLength();
        if(!year){p.style.transition='none';p.style.strokeDasharray=L;p.style.strokeDashoffset=L;return}
        if(instant||reduce){p.style.transition='none';p.style.strokeDasharray='';p.style.strokeDashoffset=0;return}
        p.style.transition='none';p.style.strokeDasharray=L;p.style.strokeDashoffset=L;p.getBoundingClientRect();
        p.style.transition=`stroke-dashoffset 1.6s cubic-bezier(.4,.1,.2,1) ${i*280}ms`;p.style.strokeDashoffset=0});
    }
    function drawHero(){draw(hsvg,{seed:7,cx:.56,cy:.5,count:10,step:31,extra:3,tone:'light'});syncHero(true)}
    function setState(s,instant){
      stage.dataset.state=s;seg.dataset.state=s;app.dataset.state=s;
      seg.querySelectorAll('button').forEach(b=>b.setAttribute('aria-selected',String(b.dataset.t===s)));
      note.textContent=s==='year'?META[lang].year:META[lang].today;
      nAll.textContent=s==='year'?'64':'18';
      syncHero(instant);
    }
    seg.addEventListener('click',e=>{const b=e.target.closest('button');if(!b)return;touched=true;setState(b.dataset.t)});
    function redraw(){if(root.hidden)return;drawAll();drawHero()}
    function show(){
      redraw();
      requestAnimationFrame(()=>requestAnimationFrame(redraw));
      if(!started){started=true;
        root.querySelectorAll('.rv').forEach(el=>io.observe(el));secSvgs.forEach(s=>io.observe(s));
        if(reduce)setState('year',true);else setTimeout(()=>{if(!touched)setState('year')},2200)}
    }
    return{show,redraw};
  }
  const roots={};
  document.querySelectorAll('.lang-root').forEach(r=>{roots[r.dataset.lang]=setupRoot(r,r.dataset.lang)});

  function setLang(lang,remember){
    if(!roots[lang])lang='sv';
    document.querySelectorAll('.lang-root').forEach(r=>{r.hidden=r.dataset.lang!==lang});
    document.documentElement.lang=lang==='en'?'en-GB':'sv';
    document.title=META[lang].title;
    const md=document.querySelector('meta[name="description"]');if(md)md.setAttribute('content',META[lang].desc);
    roots[lang].show();
  }

  // one language per page: the root on it
  setLang(document.querySelector('.lang-root').dataset.lang,false);

  // nav border
  addEventListener('scroll',()=>document.querySelectorAll('.nav').forEach(n=>n.classList.toggle('scrolled',scrollY>8)),{passive:true});
  let rt;addEventListener('resize',()=>{clearTimeout(rt);rt=setTimeout(()=>Object.values(roots).forEach(r=>r.redraw()),150)});
  if(document.fonts&&document.fonts.ready)document.fonts.ready.then(()=>Object.values(roots).forEach(r=>r.redraw()));
})();
