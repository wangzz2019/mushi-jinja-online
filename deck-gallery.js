'use strict';

const DeckGallery=(()=>{
  // A deck is a sequence of slots, not a set of distinct catalog entries.
  function build(deck,catalog,category){
    const byId=new Map(catalog.map(c=>[c.card_id,c]));
    const slots=deck.cardIds.map(id=>byId.get(id));
    const counts={'虫':0,'術':0,'強化':0,'不明':0};
    for(const card of slots)counts[card?category(card):'不明']++;
    const kinds=new Set(slots.filter(Boolean).map(c=>c.card_id)).size;
    return {slots,counts,kinds};
  }

  function create(dialog,{face,detail,category}){
    const $=selector=>dialog.querySelector(selector);
    const grid=$('#deckGalleryGrid'), art=$('#deckGalleryArt');
    const previous=$('#deckGalleryPrev'), next=$('#deckGalleryNext');
    const zoom=$('#deckGalleryZoom'), info=$('.gallery-info');
    let slots=[], index=-1, enlarged=false, start=null, swiped=false;
    const number=n=>String(n).padStart(2,'0');
    const unknown='<span class="face text-face">未登録のカード</span>';

    function enlarge(value){
      enlarged=value;
      dialog.classList.toggle('enlarged',value);
      zoom.setAttribute('aria-pressed',String(value));
      zoom.querySelector('span').textContent=value?'一覧に戻る':'拡大';
      art.setAttribute('aria-label',value?'一覧に戻る':'カードを拡大');
    }
    function select(i){
      if(!slots.length)return;
      index=(i+slots.length)%slots.length;
      const card=slots[index], button=grid.children[index];
      for(const tile of grid.children){
        if(tile===button)tile.setAttribute('aria-current','true');
        else tile.removeAttribute('aria-current');
        tile.tabIndex=tile===button?0:-1;
      }
      $('#deckGalleryPosition').textContent=number(index+1)+' / '+number(slots.length);
      $('.gallery-track span').style.width=(index+1)/slots.length*100+'%';
      art.innerHTML=card?face(card):unknown;
      $('#deckGalleryDetail').innerHTML=card?detail(card):
        '<p>カード情報が見つかりません。デッキの内容をご確認ください。</p>';
      $('#deckGalleryCredit').textContent=card?[card.card_no,card.illustrator&&'Art　'+card.illustrator].filter(Boolean).join('　／　'):'';
      if(card?.description){
        const note=document.createElement('p');
        note.className='gallery-note';
        note.textContent=card.description;
        $('#deckGalleryDetail').append(note);
      }
      info.scrollTop=0;
      if(!enlarged)button.scrollIntoView({block:'nearest',inline:'nearest'});
    }
    function toggleZoom(){
      enlarge(!enlarged);
      if(!enlarged)grid.children[index].scrollIntoView({block:'nearest',inline:'nearest'});
    }
    function open(deck,catalog){
      if(dialog.open || !deck?.cardIds?.length)return;
      const view=build(deck,catalog,category);
      slots=view.slots;
      $('#deckGalleryName').textContent=deck.name;
      $('#deckGallerySummary').textContent=slots.length+'枚 ・ '+view.kinds+'種類';
      const counts=$('#deckGalleryCounts');
      counts.replaceChildren();
      for(const [name,n] of Object.entries(view.counts)){
        if(name==='不明'&&!n)continue;
        const label=document.createElement('span');
        label.dataset.kind=name;
        label.textContent=name+' '+n;
        counts.append(label);
      }
      grid.replaceChildren();
      slots.forEach((card,i)=>{
        const tile=document.createElement('button');
        tile.type='button';
        tile.dataset.slot=String(i);
        tile.setAttribute('aria-label',(i+1)+'枚目　'+(card?.name||'未登録のカード'));
        tile.title=card?.name||'未登録のカード';
        tile.innerHTML=card?face(card):unknown;
        tile.onclick=()=>select(i);
        grid.append(tile);
      });
      previous.disabled=next.disabled=slots.length<2;
      enlarge(false);
      dialog.showModal();
      select(0);
    }
    function close(){
      if(!dialog.open)return;
      dialog.close();
      slots=[];
      start=null;
      swiped=false;
      grid.replaceChildren();
      art.replaceChildren();
    }
    $('#deckGalleryClose').onclick=close;
    previous.onclick=()=>select(index-1);
    next.onclick=()=>select(index+1);
    zoom.onclick=toggleZoom;
    art.onclick=e=>{
      if(!swiped || e.detail===0)toggleZoom();
      swiped=false;
    };
    dialog.oncancel=e=>{
      e.preventDefault();
      if(enlarged)toggleZoom();
      else close();
    };
    dialog.onkeydown=e=>{
      if(e.altKey || e.ctrlKey || e.metaKey || e.isComposing)return;
      const positions={ArrowLeft:index-1,ArrowRight:index+1,Home:0,End:slots.length-1};
      if(!Object.hasOwn(positions,e.key))return;
      e.preventDefault();
      select(positions[e.key]);
      if(grid.contains(e.target))grid.children[index].focus({preventScroll:true});
    };
    // Keep vertical scrolling and pinch-zoom native. A swipe changes cards
    // without also triggering the tap-to-enlarge action.
    art.onpointerdown=e=>{
      swiped=false;
      start=null;
      if(e.pointerType!=='touch' || !e.isPrimary)return;
      start={x:e.clientX,y:e.clientY};
    };
    art.onpointercancel=()=>{start=null};
    art.onpointerup=e=>{
      if(!start)return;
      const dx=e.clientX-start.x, dy=e.clientY-start.y;
      start=null;
      if(Math.abs(dx)<42 || Math.abs(dx)<Math.abs(dy)*1.5)return;
      swiped=true;
      select(index+(dx<0?1:-1));
    };
    return {open,close};
  }
  return {build,create};
})();
if(typeof module!=='undefined')module.exports=DeckGallery;
