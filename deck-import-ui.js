'use strict';

const DeckImportUI = (function(){
  async function loadIndex(){
    const response=await fetch('mushi_cards/deck-index.json');
    if(!response.ok)throw new Error();
    return response.json();
  }

  async function decode(file){
    if(!/^image\/(png|jpeg|webp)$/.test(file.type))throw new Error('PNG・JPEG・WebP 形式の画像を選んでください。');
    if(file.size>10*1024*1024)throw new Error('10 MB以下の画像を選んでください。');
    const url=URL.createObjectURL(file);
    try{
      const image=new Image();
      image.src=url;
      await image.decode();
      const w=image.naturalWidth, h=image.naturalHeight;
      if(!w || !h || w*h>25000000)throw new Error();
      const scale=Math.min(1,1080/w,1900/h);
      const canvas=document.createElement('canvas');
      canvas.width=Math.round(w*scale);
      canvas.height=Math.round(h*scale);
      canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
      return canvas;
    }catch{
      throw new Error('画像を開けませんでした。25メガピクセル以下の画像を選び直してください。');
    }finally{URL.revokeObjectURL(url)}
  }

  function create(catalog,onApply,getIndex=loadIndex){
    const $=id=>document.querySelector('#'+id);
    const dialog=$('deckImportDialog'), input=$('deckImageFile'), apply=$('deckImportApply');
    const grid=$('deckImportSlots'), options=$('deckImportOptions'), search=$('deckImportSearch');
    const preview=$('deckImportPreview'), status=$('deckImportStatus');
    const cards=new Map(catalog.map(c=>[c.card_id,c]));
    let index, source, slots=[], current=0, request=0;

    function reset(){
      request++;
      slots=[];
      source=null;
      grid.replaceChildren();
      options.replaceChildren();
      preview.width=0;
      search.value=input.value='';
      status.textContent='';
      status.className='';
      $('deckImportReview').hidden=true;
      $('deckImportSource').classList.remove('compact');
      $('deckImportPickLabel').textContent='画像を選択';
      apply.disabled=true;
    }
    function close(){
      reset();
      if(dialog.open)dialog.close();
    }
    function open(hasDraft){
      reset();
      $('deckImportNotice').textContent=hasDraft?
        '取り込むと編集中の内容は破棄されます。保存済みのデッキは変わりません。':
        '取り込んだ後に、デッキ名を付けて保存できます。';
      dialog.showModal();
    }
    dialog.oncancel=e=>{e.preventDefault();close()};
    $('deckImportClose').onclick=$('deckImportCancel').onclick=close;

    function crop(canvas,slot){
      const {x,y,width,height}=slot;
      canvas.width=width;
      canvas.height=height;
      canvas.getContext('2d').drawImage(source,x,y,width,height,0,0,width,height);
    }
    function describe(card){
      return 'No.'+card.card_no_all+' ・ '+DeckSearch.typeOf(card)+' ・ コスト '+card.cost+
        (card.hp?' ・ 体力 '+card.hp:'');
    }
    function showOptions(){
      const query=DeckSearch.normalize(search.value).replace(/^#|^no\.?/,'');
      const list=query?catalog.filter(c=>DeckSearch.normalize(c.name+' '+(c.name_ruby||'')).includes(query) ||
        String(c.card_no_all)===query):slots[current].matches.map(m=>cards.get(m.id));
      options.replaceChildren();
      for(const card of list){
        const button=document.createElement('button');
        button.type='button';
        button.dataset.id=card.card_id;
        button.textContent=card.name;
        const details=document.createElement('small');
        details.textContent=describe(card);
        button.append(details);
        button.onclick=()=>choose(card.card_id);
        options.append(button);
      }
      if(!list.length)options.textContent='該当するカードがありません。';
      options.scrollTop=0;
    }
    function select(i){
      current=i;
      const slot=slots[i], card=cards.get(slot.id);
      for(const button of grid.children)button.setAttribute('aria-pressed',String(Number(button.dataset.slot)===i));
      crop(preview,slot);
      $('deckImportNumber').textContent=(i+1)+' 枚目'+(slot.uncertain?' ・ 要確認':'');
      $('deckImportCurrent').textContent=card.name;
      $('deckImportInfo').textContent=describe(card);
      $('deckImportConfirm').hidden=!slot.uncertain;
      search.value='';
      showOptions();
    }
    function update(){
      const counts=new Map();
      for(const s of slots)counts.set(s.id,(counts.get(s.id)||0)+1);
      let excess=false;
      slots.forEach((s,i)=>{
        const button=grid.children[i], name=cards.get(s.id).name;
        const over=counts.get(s.id)>2;
        if(over)excess=true;
        const note=over?'3枚以上':s.uncertain?'要確認':'';
        button.classList.toggle('warning',!!note);
        button.title=(i+1)+'枚目　'+name+(note?' ・ '+note:'');
        button.querySelector('span').textContent=name;
        button.querySelector('b').textContent=note;
      });
      const pending=slots.filter(s=>s.uncertain).length;
      apply.disabled=slots.length!==20 || excess || pending>0;
      status.className=apply.disabled?'warning':'';
      status.textContent=excess?'同じカードは2枚までです。重複しているカードを修正してください。':
        pending?'要確認のカードが'+pending+'枚あります。画像を確認し、確定または修正してください。':
        '20枚を読み取りました。取り込む前に、カード名と枚数をご確認ください。';
    }
    function choose(id){
      slots[current].id=id;
      slots[current].uncertain=false;
      update();
      const next=slots.findIndex(s=>s.uncertain);
      select(next<0?current:next);
    }
    function review(){
      $('deckImportSource').classList.add('compact');
      $('deckImportPickLabel').textContent='画像を選び直す';
      $('deckImportReview').hidden=false;
      slots.forEach((slot,i)=>{
        slot.id=slot.matches[0].id;
        const button=document.createElement('button'), canvas=document.createElement('canvas');
        crop(canvas,slot);
        button.type='button';
        button.dataset.slot=i;
        button.append(canvas,document.createElement('span'),document.createElement('b'));
        button.onclick=()=>{
          select(i);
          preview.scrollIntoView?.({block:'nearest'});
        };
        grid.append(button);
      });
      update();
      select(Math.max(0,slots.findIndex(s=>s.uncertain)));
    }
    async function read(file){
      if(!file)return;
      reset();
      const token=request;
      status.textContent='カードを読み取っています…';
      try{
        const canvas=await decode(file);
        if(request!==token)return;
        if(!index){
          try{index=DeckImport.readIndex(await getIndex(),catalog)}
          catch{throw new Error('照合データを読み込めません。接続を確認してもう一度お試しください。')}
        }
        if(request!==token)return;
        const pixels=canvas.getContext('2d').getImageData(0,0,canvas.width,canvas.height);
        slots=DeckImport.recognize(pixels,index);
        source=canvas;
        review();
      }catch(error){
        if(request!==token)return;
        reset();
        status.className='warning';
        status.textContent=error.message;
      }
    }
    input.onchange=()=>read(input.files[0]);
    search.oninput=showOptions;
    $('deckImportConfirm').onclick=()=>choose(slots[current].id);
    apply.onclick=()=>{
      if(apply.disabled || slots.length!==20)return;
      const ids=slots.map(s=>s.id);
      close();
      onApply(ids);
    };
    return {open,close,read};
  }
  return {create};
})();
