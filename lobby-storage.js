'use strict';

// Keep the original keys for decks and the most recently entered name.
const LobbyStorage = (() => {
  const DECKS='mushi-jinja-decks-v1';
  const SELECTED='mushi-jinja-selected-deck-v1';
  const AI_SELECTED='mushi-jinja-ai-deck-v1';
  const AI_DIFFICULTY='mushi-jinja-ai-difficulty-v1';
  const aiDifficulties=Object.freeze({easy:'やさしい',normal:'ふつう',hard:'つよい'});
  const NAME='mushi-jinja-player-name-v1';
  const NAMES='mushi-jinja-player-names-v1';
  const cleanName=value=>typeof value==='string'?value.trim().slice(0,16):'';
  const defaultName='蟲主';
  // LAN connections over HTTP may not have crypto.randomUUID.
  const newDeckId=()=>'deck-'+Date.now()+'-'+Math.random().toString(36).slice(2);

  function deckProblem(cardIds){
    if(cardIds.length!==20)return 'デッキは20枚にしてください';
    const counts=new Map();
    for(const id of cardIds){
      if(typeof id!=='string'||!id)return 'カードが正しくありません';
      counts.set(id,(counts.get(id)||0)+1);
      if(counts.get(id)>2)return '同じカードは1デッキに2枚までです';
    }
    return null;
  }

  function create(storage){
    // A blocked or full localStorage should not stop the current match.
    const temporary=new Map();
    let persistent=true;
    function read(key){
      if(temporary.has(key))return temporary.get(key);
      try{return storage.getItem(key)}
      catch{persistent=false;return null}
    }
    function write(key,value){
      try{storage.setItem(key,value);temporary.delete(key)}
      catch{persistent=false;temporary.set(key,value)}
    }
    function list(key){
      try{
        const data=JSON.parse(read(key)||'[]');
        if(Array.isArray(data))return data;
      }catch{ /* Preserve an unreadable collection instead of overwriting it. */ }
      persistent=false;
      temporary.set(key,'[]');
      return [];
    }
    function saveList(key,items){
      const data=JSON.stringify(items);
      if(temporary.has(key))temporary.set(key,data);
      else write(key,data);
    }

    // Import the legacy name only once. Input updates the last name without
    // registering each partially typed name as a separate player.
    if(read(NAMES)===null){
      const legacy=cleanName(read(NAME));
      saveList(NAMES,legacy?[legacy]:[]);
    }
    const names=()=>[...new Set(list(NAMES).map(cleanName).filter(Boolean))];
    const lastName=()=>cleanName(read(NAME))||defaultName;
    function setName(value,save=false){
      const name=cleanName(value)||defaultName;
      if(save){
        const saved=names();
        if(!saved.includes(name))saveList(NAMES,[...saved,name]);
      }
      write(NAME,name);
      return name;
    }
    function deleteName(name){
      const saved=names().filter(n=>n!==name);
      saveList(NAMES,saved);
      if(lastName()===name)setName(saved[0]||defaultName);
      return lastName();
    }

    const decks=()=>list(DECKS).filter(d=>d && typeof d.id==='string' &&
      typeof d.name==='string' && Array.isArray(d.cardIds));
    const selectedDeck=()=>{
      const saved=decks(),id=read(SELECTED);
      return saved.find(d=>d.id===id)||saved[0]||null;
    };
    const selectDeck=id=>write(SELECTED,id||'');
    // Store only the ID. Edits follow the saved deck, and a missing deck
    // always falls back to the built-in opponent, never another local deck.
    function aiDecks(catalog=[],saved=decks()){
      const known=catalog.length?new Set(catalog.map(c=>c.card_id)):null;
      return saved.filter(d=>d.id && d.name.trim() && !deckProblem(d.cardIds) &&
        (!known || d.cardIds.every(id=>known.has(id))));
    }
    function selectedAiDeck(choices=aiDecks()){
      const id=read(AI_SELECTED);
      return choices.find(d=>d.id===id)||null;
    }
    const selectAiDeck=id=>write(AI_SELECTED,id||'');
    const difficulty=value=>typeof value==='string' && Object.hasOwn(aiDifficulties,value)?value:'normal';
    const selectedAiDifficulty=()=>difficulty(read(AI_DIFFICULTY));
    const selectAiDifficulty=value=>write(AI_DIFFICULTY,difficulty(value));
    function uniqueName(base,taken,next=new Map()){
      let name=base;
      for(let i=next.get(base)||2;taken.has(name);i++){
        const suffix=' '+i;
        name=base.slice(0,24-suffix.length).replace(/[\uD800-\uDBFF]$/,'')+suffix;
        next.set(base,i+1);
      }
      return name;
    }
    function previewImport(incoming,catalog,existing=decks()){
      if(!Array.isArray(incoming)||!incoming.length)throw new Error('デッキがありません。');
      const known=new Set(catalog.map(c=>c.card_id));
      const taken=new Set(existing.map(d=>d.name)), next=new Map();
      return incoming.map((item,i)=>{
        const label=(i+1)+'個目のデッキ：';
        const base=typeof item?.name==='string'?item.name.trim():'';
        if(!base || base.length>24 || /[\u0000-\u001f\u007f]/.test(base)){
          throw new Error(label+'デッキ名は1～24文字で指定してください。');
        }
        if(!Array.isArray(item.cardIds))throw new Error(label+'カード一覧がありません。');
        const problem=deckProblem(item.cardIds);
        if(problem)throw new Error(label+problem);
        if(item.cardIds.some(id=>!known.has(id)))throw new Error(label+'未登録のカードが含まれています。');
        const name=uniqueName(base,taken,next);
        taken.add(name);
        return {name,cardIds:item.cardIds.slice()};
      });
    }
    function importDecks(incoming,catalog,expectedNames){
      // Re-read immediately before committing. Never replace unreadable data,
      // or report a successful restore if only the in-memory fallback worked.
      let existing;
      try{
        if(!temporary.has(DECKS))existing=JSON.parse(storage.getItem(DECKS)??'[]');
      }catch{}
      if(!Array.isArray(existing)||existing.some(d=>!d||typeof d.name!=='string')){
        throw new Error('保存先を読み取れません。ブラウザの保存設定とデッキのデータを確認してください。');
      }
      const plan=previewImport(incoming,catalog,existing);
      if(plan.length!==expectedNames.length || plan.some((d,i)=>d.name!==expectedNames[i])){
        throw new Error('保存済みのデッキが変更されました。取り込み後の名前をもう一度確認してください。');
      }
      const added=plan.map(d=>({id:newDeckId(),...d}));
      try{
        storage.setItem(DECKS,JSON.stringify(existing.concat(added)));
      }catch{
        throw new Error('保存できませんでした。ブラウザの空き容量や保存設定を確認してください。デッキは追加されていません。');
      }
      return added;
    }
    function saveDeck(name,cardIds,original=null,asCopy=false){
      const problem=deckProblem(cardIds);
      if(problem)throw new Error(problem);
      // Read the list again so saving from another tab keeps unrelated decks.
      const saved=decks();
      const update=original && !asCopy;
      const index=update?saved.findIndex(d=>d.id===original.id):-1;
      if(update && (index<0 || saved[index].name!==original.name ||
        JSON.stringify(saved[index].cardIds)!==JSON.stringify(original.cardIds))){
        throw new Error('別の画面で変更されたデッキです。「別名で保存」を選んでください。');
      }
      name=name.trim().slice(0,24);
      if(asCopy && original && (!name || name===original.name)){
        const suffix=' のコピー';
        name=uniqueName(original.name.slice(0,24-suffix.length)+suffix,new Set(saved.map(d=>d.name)));
      }
      if(!name)name=uniqueName('マイデッキ',new Set(saved.map(d=>d.name)));
      if(saved.some((d,i)=>d.name===name && i!==index))throw new Error('同じデッキ名が使われています。別の名前を入力してください。');
      const id=update?original.id:newDeckId();
      const deck={id,name,cardIds:cardIds.slice()};
      if(update)saved[index]=deck;
      else saved.push(deck);
      saveList(DECKS,saved);
      selectDeck(id);
      return deck;
    }
    function deleteDeck(id){
      const saved=decks().filter(d=>d.id!==id);
      saveList(DECKS,saved);
      if(read(SELECTED)===id)selectDeck(saved[0]?.id);
      if(read(AI_SELECTED)===id)selectAiDeck(null);
      return selectedDeck();
    }
    return {names,lastName,setName,deleteName,decks,selectedDeck,selectDeck,saveDeck,deleteDeck,previewImport,importDecks,
      aiDecks,selectedAiDeck,selectAiDeck,selectedAiDifficulty,selectAiDifficulty,
      get persistent(){return persistent}};
  }
  return {create,aiDifficulties};
})();
if(typeof module!=='undefined')module.exports=LobbyStorage;
