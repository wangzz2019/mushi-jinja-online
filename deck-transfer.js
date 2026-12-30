'use strict';

// The same portable format is used for a single deck and a full backup.
// Local record IDs, player identity and preferences stay in this browser.
const DeckTransfer = (function(){
  const format='mushi-jinja-decks', version=1;
  function encode(decks){
    return JSON.stringify({format,version,decks:decks.map(({name,cardIds})=>({name,cardIds}))});
  }
  function decode(text){
    let file;
    try{file=JSON.parse(text.replace(/^\uFEFF/,''))}
    catch{throw new Error('JSONを読み取れません。ダウンロードしたファイルを選んでください。')}
    if(file?.format!==format || !Array.isArray(file.decks)){
      throw new Error('蟲神器 Online のデッキファイルを選んでください。');
    }
    if(file.version!==version)throw new Error('このファイルのバージョンには対応していません。');
    if(!file.decks.length)throw new Error('ファイルにデッキがありません。');
    // Each valid record needs at least 20 × 32 ID characters. Avoid creating
    // a huge option list from a small, malformed array of empty values.
    if(file.decks.length>25000)throw new Error('デッキの件数が多すぎます。ファイルを確認してください。');
    // Validate the selected records later so a valid deck can be recovered
    // individually even if another entry is damaged or from a newer catalog.
    return file.decks;
  }

  function create(saved,catalog,download,onImported){
    const $=id=>document.getElementById(id);
    const dialog=$('deckTransferDialog'), input=$('deckTransferFile');
    const select=$('deckTransferSelect'), apply=$('deckTransferApply');
    const preview=$('deckTransferPreview'), error=$('deckTransferError'), status=$('deckTransferStatus');
    const cards=new Map(catalog.map(c=>[c.card_id,c.name]));
    let importing=false, request=0, entries=[], expectedNames=[];

    function clear(){
      request++;
      entries=[];
      expectedNames=[];
      select.replaceChildren();
      $('deckTransferScope').hidden=true;
      preview.replaceChildren();
      status.textContent=error.textContent='';
      apply.disabled=true;
    }
    function close(){
      clear();
      input.value='';
      if(dialog.open)dialog.close();
    }
    function selection(){
      return select.value==='all'?entries:[entries[Number(select.value)]];
    }
    function row(deck,original,expanded){
      const li=document.createElement('li'), details=document.createElement('details');
      const summary=document.createElement('summary');
      summary.textContent=deck.name===original?deck.name:original+' → '+deck.name;
      if(deck.name!==original)summary.className='renamed';
      const contents=document.createElement('p');
      function listCards(){
        if(contents.textContent)return;
        const counts=new Map();
        for(const id of deck.cardIds)counts.set(id,(counts.get(id)||0)+1);
        contents.textContent=Array.from(counts,([id,n])=>(cards.get(id)||'未登録')+' ×'+n).join('、');
      }
      details.append(summary,contents);
      details.ontoggle=()=>{if(details.open)listCards()};
      if(expanded){details.open=true;listCards()}
      li.append(details);
      return li;
    }
    function review(){
      apply.disabled=true;
      status.textContent=error.textContent='';
      preview.replaceChildren();
      if(!entries.length)return;
      const chosen=selection();
      try{
        const plan=importing?saved.previewImport(chosen,catalog):chosen;
        expectedNames=plan.map(d=>d.name);
        let changed=0;
        plan.forEach((deck,i)=>{
          if(deck.name!==chosen[i].name)changed++;
          preview.append(row(deck,chosen[i].name,plan.length===1));
        });
        status.textContent='対象：'+plan.length+'件'+(changed?'（同名のため'+changed+'件を別名で追加）':'');
        apply.disabled=false;
      }catch(e){error.textContent=e.message}
    }
    function show(decks,selectedId){
      entries=decks;
      select.add(new Option('すべてのデッキ（'+decks.length+'件）','all'));
      decks.forEach((d,i)=>{
        const name=typeof d?.name==='string'?d.name.slice(0,24):'名前なし';
        select.add(new Option((i+1)+'　'+name,String(i)));
      });
      const current=importing?-1:decks.findIndex(d=>d.id===selectedId);
      select.value=current<0?'all':String(current);
      $('deckTransferScope').hidden=decks.length<2;
      review();
    }
    function open(mode,selectedId){
      clear();
      input.value='';
      importing=mode==='import';
      $('deckTransferTitle').textContent=importing?'デッキをインポート':'デッキをエクスポート';
      $('deckTransferPicker').hidden=!importing;
      $('deckTransferHelp').textContent=importing?
        'JSONファイルから、1件またはすべてを追加します。同じ名前のデッキは別名で保存します。':
        'デッキ名とカード20枚のIDをJSONファイルに保存します。プレイヤー名や対戦記録は含まれません。';
      apply.textContent=importing?'インポート':'ダウンロード';
      if(!importing)show(saved.decks(),selectedId);
      dialog.showModal();
    }
    input.onchange=async()=>{
      const file=input.files[0];
      clear();
      if(!file)return;
      if(file.size>16*1024*1024){
        error.textContent='16 MB以下のJSONファイルを選んでください。';
        return;
      }
      const token=request;
      status.textContent='ファイルを読み込んでいます…';
      let text;
      try{text=await file.text()}
      catch{
        if(token===request){
          status.textContent='';
          error.textContent='ファイルを開けません。もう一度選んでください。';
        }
        return;
      }
      if(token!==request)return;
      try{show(decode(text))}
      catch(e){clear();error.textContent=e.message}
    };
    select.onchange=review;
    $('deckTransferClose').onclick=$('deckTransferCancel').onclick=close;
    dialog.oncancel=e=>{e.preventDefault();close()};
    apply.onclick=()=>{
      if(!dialog.open || apply.disabled)return;
      const chosen=selection();
      if(!importing){
        const label=chosen.length===1?chosen[0].name.replace(/[<>:"/\\|?*\x00-\x1F\u202a-\u202e\u2066-\u2069]/g,'_'):'すべて';
        const now=new Date();
        const stamp=[now.getFullYear(),now.getMonth()+1,now.getDate(),now.getHours(),now.getMinutes(),now.getSeconds()]
          .map(n=>String(n).padStart(2,'0')).join('');
        try{
          const blob=new Blob([encode(chosen)],{type:'application/json;charset=utf-8'});
          download(dialog,blob,'蟲神器_デッキ_'+label+'_'+stamp+'.json');
          close();
        }catch{error.textContent='ダウンロードできません。ブラウザの設定を確認してください。'}
        return;
      }
      let added;
      try{added=saved.importDecks(chosen,catalog,expectedNames)}
      catch(e){
        review();
        error.textContent=e.message;
        return;
      }
      close();
      onImported(added);
    };
    return {open,close};
  }
  return {create,encode,decode};
})();
if(typeof module!=='undefined')module.exports=DeckTransfer;
