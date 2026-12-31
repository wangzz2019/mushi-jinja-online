(function(){
  var $=function(s){return document.querySelector(s)}, $$=function(s){return Array.prototype.slice.call(document.querySelectorAll(s))};
  var toast=function(m){var t=$('#toast');if(!t)return;t.textContent=m;t.classList.add('show');clearTimeout(window.__mt);window.__mt=setTimeout(function(){t.classList.remove('show')},2400)};
  var ws=null, playerId=null, state=null, catalog=[], selectedCard=null, selectedAttacker=null;
  var turnTimer=null, turnDeadline=0;
  // Per-tab storage lets two people play in separate tabs of the same browser.
  const resumeKey='mushi-jinja-match-v1';
  const deckLabelsKey='mushi-jinja-match-labels-v1';
  let resumeToken=null, seatToken=null, deckLabels={};
  try{
    resumeToken=window.sessionStorage.getItem(resumeKey);
    if(resumeToken)deckLabels=JSON.parse(window.sessionStorage.getItem(deckLabelsKey))||{};
  }catch{}
  function rememberMatch(token){
    if(resumeToken===token)return;
    resumeToken=token;
    try{
      if(token){
        window.sessionStorage.setItem(resumeKey,token);
        window.sessionStorage.setItem(deckLabelsKey,JSON.stringify(deckLabels));
      }else{
        window.sessionStorage.removeItem(resumeKey);
        window.sessionStorage.removeItem(deckLabelsKey);
      }
    }catch{
      if(token)toast('このタブでは再読み込み後に対戦を復元できません');
    }
  }
  let storage;
  try { storage=window.localStorage; } catch { /* Storage may be blocked. */ }
  const saved=LobbyStorage.create(storage);
  const audio=typeof BattleAudio==='undefined'?null:BattleAudio.create(window,storage);
  const soundToggle=$('#soundToggle');
  function syncSoundButton(){
    soundToggle.disabled=!audio?.supported;
    soundToggle.setAttribute('aria-pressed',String(!!audio?.enabled));
    soundToggle.querySelector('b').textContent=audio?.enabled?'ON':'OFF';
    soundToggle.title=!audio?.supported?'このブラウザでは効果音を再生できません':
      audio.enabled?'効果音をオフにする':'効果音をオンにする';
  }
  soundToggle.onclick=()=>{audio.toggle();syncSoundButton()};
  if(audio)document.addEventListener('click',()=>state?.status==='playing'?audio.unlock():audio.resume(),true);
  syncSoundButton();
  let playerName=saved.lastName(),currentDeck=saved.selectedDeck();
  let pendingMinutes=null;
  // The editor has its own draft. Lobby messages may arrive while it is open.
  let editingDeck=null,deckIds=[];
  let deckImporter=null,deckTransfer=null,deckGallery=null;

  function send(action,extra){if(!ws||ws.readyState!==1){toast('サーバーに接続されていません');return}var x=extra||{};x.action=action;ws.send(JSON.stringify(x))}
  function image(c){return 'mushi_cards/images/'+c.card_id+'.png'}
  function locked(){return !!state?.lobby?.you?.ready}

  function rememberPlayerName(save=false){
    const input=$('#playerName');
    playerName=saved.setName(input.value,save);
    if(save){
      input.value=playerName;
      updateLobby();
    }
    $('#deletePlayerBtn').disabled=locked() || !saved.names().includes(input.value.trim());
    $('#localWarning').hidden=saved.persistent;
  }

  function lobby(){
    if($('#lobbyOverlay'))return;
    document.body.append($('#lobbyTemplate').content.cloneNode(true));
    $('#lobbyHeader').append(soundToggle);
    $('.battle-layout').hidden=true;
    $('.topbar').inert=true;
    const input=$('#playerName');
    input.value=playerName;
    input.oninput=()=>rememberPlayerName();
    input.onkeydown=e=>{
      if(e.key==='Enter' && !e.isComposing)$('#savePlayerBtn').click();
    };
    $('#savePlayerBtn').onclick=()=>{
      if(!input.value.trim())return toast('プレイヤー名を入力してください');
      rememberPlayerName(true);
      if(saved.persistent)toast('「'+playerName+'」を保存しました');
    };
    $('#playerSelect').onchange=function(){
      if(!this.value)return;
      input.value=this.value;
      this.value='';
      rememberPlayerName();
    };
    $('#deletePlayerBtn').onclick=()=>{
      const name=input.value.trim();
      if(!window.confirm('保存した名前「'+name+'」を削除しますか？ デッキは残ります。'))return;
      input.value=playerName=saved.deleteName(name);
      updateLobby();
    };
    $('#deckSelect').onchange=function(){
      currentDeck=saved.decks().find(d=>d.id===this.value)||null;
      saved.selectDeck(currentDeck?.id);
      updateLobby();
    };
    $('#aiDeckSelect').onchange=function(){
      saved.selectAiDeck(this.value);
      $('#localWarning').hidden=saved.persistent;
    };
    const difficulty=$('#aiDifficulty');
    difficulty.replaceChildren(...Object.entries(LobbyStorage.aiDifficulties).map(([id,label])=>new Option(label,id)));
    difficulty.value=saved.selectedAiDifficulty();
    difficulty.onchange=function(){
      saved.selectAiDifficulty(this.value);
      $('#localWarning').hidden=saved.persistent;
    };
    $('#turnMinutes').onchange=function(){
      pendingMinutes=Number(this.value);
      send('setTurnMinutes',{turnMinutes:pendingMinutes});
    };
    $('#newDeckBtn').onclick=()=>openBuilder(null);
    $('#editDeckBtn').onclick=()=>openBuilder(currentDeck);
    $('#viewDeckBtn').onclick=()=>{
      if(!currentDeck?.cardIds.length || !catalog.length)return;
      if(!deckGallery)deckGallery=DeckGallery.create($('#deckGalleryDialog'),{face,detail:details,category});
      deckGallery.open(currentDeck,catalog);
    };
    $('#exportDeckBtn').onclick=()=>openDeckTransfer('export');
    $('#importDeckFileBtn').onclick=()=>openDeckTransfer('import');
    $('#deleteDeckBtn').onclick=()=>{
      if(!currentDeck || !window.confirm('デッキ「'+currentDeck.name+'」を削除しますか？ この操作は元に戻せません。'))return;
      currentDeck=saved.deleteDeck(currentDeck.id);
      updateLobby();
    };
    $('#readyBtn').onclick=()=>ready();
    $('#aiBtn').onclick=()=>ready('ai');
  }
  function openDeckTransfer(mode){
    if(locked() || (mode==='import' && !catalog.length))return;
    deckTransfer=DeckTransfer.create(saved,catalog,downloadFile,added=>{
      if(added.length===1 || !currentDeck){
        currentDeck=added[0];
        saved.selectDeck(currentDeck.id);
      }
      updateLobby();
      toast('デッキを'+added.length+'件インポートしました');
    });
    deckTransfer.open(mode,currentDeck?.id);
  }
  function timeOption(minutes){
    return Number.isInteger(minutes)?minutes+'分':clockLabel(minutes*60000);
  }
  function updateTurnSetting(me,op){
    const select=$('#turnMinutes'), options=state?.lobby?.turnMinuteOptions;
    if(options && !select.childElementCount){
      select.replaceChildren(...options.map(n=>new Option(timeOption(n),String(n))));
    }
    // A peer's update can arrive while our own selection is still in flight.
    if(me?.turnMinutes===pendingMinutes)pendingMinutes=null;
    if(me)select.value=String(pendingMinutes??me.turnMinutes);
    select.disabled=connectionLost || !options;
    setText('#opponentTime',op?.connected?'相手：'+timeOption(op.turnMinutes):'相手：接続待ち');
    $('#timeMismatch').hidden=!state?.lobby?.timeMismatch;
  }
  function updateLobby(){
    if(resumeToken || (state && state.status!=='waiting'))return;
    lobby();
    const names=saved.names(), decks=saved.decks();
    const me=state?.lobby?.you,op=state?.lobby?.opponent,prepared=locked();
    if(prepared)deckTransfer?.close();
    updateTurnSetting(me,op);
    if(!prepared)currentDeck=decks.find(d=>d.id===currentDeck?.id)||saved.selectedDeck();
    const selector=$('#playerSelect');
    selector.replaceChildren(new Option('保存した名前（'+names.length+'）',''),...names.map(name=>new Option(name,name)));
    selector.disabled=prepared || !names.length;
    $('#deletePlayerBtn').disabled=prepared || !names.includes($('#playerName').value.trim());
    for(const id of ['#playerName','#savePlayerBtn','#newDeckBtn'])$(id).disabled=prepared;

    const list=$('#deckSelect');
    list.replaceChildren(...decks.map(d=>new Option(d.name+'（'+d.cardIds.length+'/20）',d.id)));
    if(!decks.length)list.add(new Option('デッキなし',''));
    if(currentDeck)list.value=currentDeck.id;
    setText('#deckCount','（'+decks.length+'）');
    list.disabled=prepared || !decks.length;
    // The player may inspect the submitted deck while waiting for an opponent.
    $('#viewDeckBtn').disabled=!currentDeck?.cardIds.length || !catalog.length;
    $('#editDeckBtn').disabled=$('#deleteDeckBtn').disabled=prepared || !currentDeck;
    $('#exportDeckBtn').disabled=prepared || !decks.length;
    $('#importDeckFileBtn').disabled=prepared || !catalog.length;
    const alone=op?.connected===false;
    const aiList=$('#aiDeckSelect');
    $('#aiDeckRow').hidden=!alone;
    aiList.disabled=$('#aiDifficulty').disabled=!alone || connectionLost;
    if(alone){
      const choices=saved.aiDecks(catalog,decks);
      aiList.replaceChildren(new Option('AI・三色デッキ（標準）',''),
        ...choices.map(d=>new Option(d.name+(d.id===currentDeck?.id?'（自分と同じ）':''),d.id)));
      aiList.value=saved.selectedAiDeck(choices)?.id||'';
    }
    const canStart=!connectionLost && me?.connected && currentDeck?.cardIds.length===20;
    $('#readyBtn').disabled=!canStart || prepared;
    setText('#readyBtn',prepared?'準備完了':alone?'相手を待つ':'このデッキで開始準備');
    $('#aiBtn').hidden=!alone;
    $('#aiBtn').disabled=!canStart || !alone;
    $('#localWarning').hidden=saved.persistent;
    setText('#myReadyText','あなた：'+(prepared?'準備完了（'+me.cardCount+'/20）':'未準備'));
    setText('#opReadyText',op?.ready?'相手：準備完了（'+op.cardCount+'/20）':op?.connected?'相手：未準備':'相手：接続待ち');
    $('#myReadyLight').classList.toggle('ready',prepared);
    $('#opReadyLight').classList.toggle('ready',!!op?.ready);
    setText('#lobbyHint',prepared && op?.ready && state.lobby.timeMismatch?'残り時間が一致すると自動で対戦が始まります。':
      prepared?(alone?'相手の入室を待っています。AIとの対戦に切り替えられます。':'相手の準備完了を待っています。'):
      !currentDeck?'「＋ 新規作成」で最初のデッキを作りましょう。':
      currentDeck.cardIds.length!==20?'デッキを編集して20枚にしてください。':
      alone?'「AIと対戦」を押すと、選んだ制限時間ですぐに始まります。':'対戦に使う名前とデッキを確認してください。');
  }

  // Another tab may be preparing a separate player on the same computer.
  // Share saved options without switching this tab's current player or deck.
  window.addEventListener('storage',event=>{
    if(event.key && !['mushi-jinja-decks-v1','mushi-jinja-player-names-v1'].includes(event.key))return;
    if(state?.status!=='waiting')return;
    updateLobby();
  });
  let deckIndex=null;
  const stats=[['cost','コスト'],['hp','体力'],['attack','攻撃力']];

  function showFilters(show){
    $('#toggleFilters').setAttribute('aria-expanded',String(show));
    $('#extraFilters').hidden=!show;
  }

  function initFilters(){
    $('#statFilters').innerHTML=stats.map(([key,label])=>`
      <div class="stat-filter" ${key==='cost'?'':'data-insect'}>
        <label for="${key}Filter">${label}</label>
        <div class="stat-controls">
          <select id="${key}Filter" name="${key}"><option value="">すべて</option></select>
          <span hidden>〜</span>
          <select name="${key}Max" aria-label="${label}の上限" hidden><option value="">上限なし</option></select>
          <select name="${key}Mode" aria-label="${label}の条件">
            <option value="eq">一致</option><option value="min">以上</option>
            <option value="max">以下</option><option value="range">範囲</option>
          </select>
        </div>
      </div>`).join('');
    const form=$('#deckFilters');
    form.onsubmit=e=>e.preventDefault();
    form.oninput=e=>{if(e.target.tagName==='INPUT')renderBuilder()};
    form.onchange=e=>{if(e.target.tagName==='SELECT')renderBuilder()};
    $('#toggleFilters').onclick=()=>showFilters($('#extraFilters').hidden);
    $('#clearFilters').onclick=()=>{form.reset();renderBuilder()};
    showFilters(!matchMedia('(max-width:700px), (max-height:620px)').matches);
  }

  function populateFilters(){
    const form=$('#deckFilters');
    if(!deckIndex || form.dataset.loaded)return;
    form.dataset.loaded='true';
    const fill=(key,options)=>{
      const select=form.elements.namedItem(key);
      for(const option of options)select.add(new Option(option,option));
    };
    fill('rarity',deckIndex.rarities);
    const packSelect=form.elements.namedItem('pack');
    for(const {label,value} of deckIndex.packOptions)packSelect.add(new Option(label,value));
    $('#familyList').replaceChildren(...deckIndex.families.map(f=>new Option(f,f)));
    for(const [key] of stats){
      fill(key,deckIndex[key]);
      fill(key+'Max',deckIndex[key]);
    }
  }

  function filterValues(){
    const form=$('#deckFilters');
    const insects=['all','虫'].includes($('#cardTypeFilter').value);
    for(const el of form.querySelectorAll('[data-insect] :is(input,select)')){
      el.disabled=!insects;
      if(!insects)el.value=el.name.endsWith('Mode')?'eq':'';
    }
    for(const [key] of stats){
      const range=form.elements.namedItem(key+'Mode').value==='range';
      const start=form.elements.namedItem(key),end=form.elements.namedItem(key+'Max');
      start.options[0].textContent=range?'下限なし':'すべて';
      end.hidden=end.previousElementSibling.hidden=!range;
      end.disabled=!range || start.disabled;
    }
    const filters=Object.fromEntries(new FormData(form));
    const active=['color','family','rarity','pack'].filter(k=>filters[k]?.trim()).length+
      stats.filter(([k])=>filters[k] || filters[k+'Max']).length;
    setText('#filterCount',active?' ('+active+')':'');
    return filters;
  }

  function openBuilder(deck){
    if(locked())return;
    editingDeck=deck;
    deckIds=deck?deck.cardIds.slice():[];
    if(!$('#builderOverlay')){
      document.body.append($('#deckEditor').content.cloneNode(true));
      initFilters();
      $('#closeBuilder').onclick=closeBuilder;
      $('#saveDeckBtn').onclick=()=>saveDeck(false);
      $('#saveDeckAsBtn').onclick=()=>saveDeck(true);
      $('#importDeckBtn').onclick=()=>{
        if(!catalog.length)return toast('カードデータの読み込みをお待ちください。');
        if(!deckImporter)deckImporter=DeckImportUI.create(catalog,ids=>{
          if(locked() || !$('#builderOverlay.show'))return;
          // Imports are always new drafts, even when opened from a saved deck.
          openBuilder(null);
          deckIds=ids;
          renderSelection();
          $('#deckNameInput').focus();
        });
        deckImporter.open(deckIds.length>0 || !!$('#deckNameInput').value);
      };
      $('#catalogGrid').onclick=e=>{
        const button=e.target.closest('[data-add]');
        if(!button)return;
        const id=button.dataset.add;
        if(deckIds.length>=20)return toast('デッキは20枚までです');
        if(deckIds.filter(cardId=>cardId===id).length>=2)return toast('同じカードは1デッキに2枚までです');
        deckIds.push(id);
        renderSelection();
      };
      $('#selectedList').onclick=e=>{
        const button=e.target.closest('[data-remove]');
        if(!button)return;
        const i=deckIds.lastIndexOf(button.dataset.remove);
        if(i>=0)deckIds.splice(i,1);
        renderSelection();
      };
    }
    $('#builderOverlay').classList.add('show');
    $('#lobbyOverlay').inert=true;
    setText('#builderTitle',deck?'デッキを編集':'デッキを新規作成');
    $('#deckNameInput').value=deck?deck.name:'';
    setText('#saveDeckBtn',deck?'上書き保存':'保存');
    $('#saveDeckAsBtn').hidden=!deck;
    renderBuilder();
  }

  // Adding a card should not reload the card images or reset the scroll position.
  function renderSelection(){
    const counts=new Map();
    for(const id of deckIds)counts.set(id,(counts.get(id)||0)+1);
    setText('#selectedCount',deckIds.length+' / 20');
    $('#selectedList').innerHTML=Array.from(counts,([id,n])=>{
      const c=catalog.find(c=>c.card_id===id);
      return c?'<button class="selected-card" data-remove="'+escapeText(id)+'"><span>'+
        escapeText(c.name)+'</span><b>×'+n+'</b></button>':'';
    }).join('') || '<p class="empty-selection">まだカードがありません</p>';
    for(const button of $$('#catalogGrid [data-add]')){
      const n=counts.get(button.dataset.add)||0;
      button.classList.toggle('in-deck',n>0);
      const badge=button.querySelector('b');
      badge.hidden=!n;
      badge.textContent=n?'×'+n:'';
    }
  }

  function catalogItem({card:c,type,family,rarities,attacks}){
    const label=type==='虫'?(c.color==='無'?'無色':c.color):type;
    const line=[label,'コスト '+c.cost,...rarities].join(' ・ ');
    const values=type==='虫'?'体 '+c.hp+'　攻 '+(attacks.join('/')||'—'):'';
    const summary=[cardSummary(c),family,values,rarities.join(' / ')].filter(Boolean).join('\n');
    return '<button class="catalog-card" data-add="'+escapeText(c.card_id)+'" title="'+escapeText(summary)+'">'+
      '<img loading="lazy" src="'+escapeText(image(c))+'" alt="" onerror="this.onerror=null;this.src=\'https://bsymntn.com/img/card/'+escapeText(c.card_id)+'.png\'">'+
      '<span>'+escapeText(c.name)+'</span><small>'+escapeText(line)+'</small>'+
      (values?'<small>'+escapeText(values)+'</small>':'')+
      (family?'<small class="card-family">'+escapeText(family)+'</small>':'')+
      '<b hidden></b></button>';
  }

  function renderBuilder(){
    populateFilters();
    const filters=filterValues();
    const list=deckIndex?DeckSearch.search(deckIndex,filters):[];
    const invalid=stats.find(([k])=>filters[k] && filters[k+'Max'] && Number(filters[k])>Number(filters[k+'Max']));
    let hint='カードを押して追加';
    if(filters.type==='術' || filters.type==='強化')hint='色・所属科・体力・攻撃力は虫カードのみ';
    else if(filters.attack || filters.attackMax)hint='攻撃力はどちらかの技が一致すれば表示';
    setText('#filterHint',hint);
    setText('#catalogCount',deckIndex?list.length+' / '+catalog.length+' 枚':'読み込み中…');
    const grid=$('#catalogGrid');
    const empty=invalid?invalid[1]+'の下限を上限以下にしてください。':
      '該当するカードがありません。検索条件を変更してください。';
    grid.innerHTML=list.length?list.map(catalogItem).join(''):deckIndex?'<p class="no-cards">'+empty+'</p>':'';
    grid.scrollTop=0;
    renderSelection();
  }
  function saveDeck(asCopy){
    try{
      currentDeck=saved.saveDeck($('#deckNameInput').value,deckIds,editingDeck,asCopy);
    }catch(error){
      toast(error.message);
      return;
    }
    closeBuilder();
    if(saved.persistent)toast('「'+currentDeck.name+'」を保存しました');
  }

  function closeBuilder(){
    deckImporter?.close();
    editingDeck=null;
    deckIds=[];
    $('#builderOverlay').classList.remove('show');
    $('#lobbyOverlay').inert=false;
    updateLobby();
  }

  function ready(mode){
    if(mode==='ai' ? state?.lobby?.opponent.connected!==false : locked())return;
    if(currentDeck?.cardIds.length!==20)return openBuilder(currentDeck);
    const aiId=mode==='ai' && $('#aiDeckSelect').value;
    const custom=aiId && saved.aiDecks(catalog).find(d=>d.id===aiId);
    if(aiId && !custom){
      updateLobby();
      return setText('#lobbyHint','AIのデッキが見つかりません。もう一度選んでください。');
    }
    audio?.unlock();
    saved.selectDeck(currentDeck.id);
    rememberPlayerName(true);
    // Keep local labels out of the ready message, even when the opponent hosts the server.
    deckLabels={you:currentDeck.name,ai:custom?.name};
    const message={mode,cardIds:currentDeck.cardIds,name:playerName,
      turnMinutes:Number($('#turnMinutes').value)};
    if(mode==='ai')message.aiDifficulty=$('#aiDifficulty').value;
    if(custom)message.aiDeck={cardIds:custom.cardIds};
    send('ready',message);
  }
  // The lobby overlay is created on demand and its base CSS is visible. Remove it
  // completely when the match starts so a stale modal cannot cover the board.
  function closeLobby(){
    deckGallery?.close();
    deckGallery=null;
    deckTransfer?.close();
    deckTransfer=null;
    deckImporter?.close();
    deckImporter=null;
    if($('#lobbyOverlay'))$('#showLog').before(soundToggle);
    $('.battle-layout').hidden=false;
    $('.topbar').inert=false;
    document.querySelectorAll('#lobbyOverlay,#builderOverlay').forEach(el=>el.remove());
  }
  function setText(sel,value){var el=$(sel);if(el)el.textContent=value}
  function avatarText(name,fallback){var value=(name||fallback||'?').trim();return value?Array.from(value)[0]:'?'}
  function backs(count){return Array(Math.max(0,Number(count)||0)).fill('<div class="territory-back"></div>').join('')}

  const dialog=$('#effectDialog'), form=$('#effectForm');
  let selected=null, currentDialog=null, sending=false, connectionLost=false;
  function escapeText(value) {
    const chars={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'};
    return String(value??'').replace(/[&<>"']/g, ch=>chars[ch]);
  }
  function category(c){return DeckSearch.typeOf(c)}
  function cardSummary(c){
    return [c.name, category(c)+' ・ コスト '+c.cost, c.spell_text, ...[1,2].map(i=>{
      const prefix='skill'+i+'_';
      return [c[prefix+'name'],c[prefix+'text']].filter(Boolean).join('　');
    })].filter(Boolean).join('\n');
  }
  function face(c,cls=''){
    if(!c?.card_id) return '<span class="territory-back"></span>';
    return '<img class="face '+cls+'" src="'+escapeText(image(c))+'" alt="'+escapeText(c.name)+'">';
  }
  // Preserve a readable card face even on clients without a local image cache.
  document.addEventListener('error',event=>{
    const img=event.target;
    if(!(img instanceof HTMLImageElement) || !img.matches('.face'))return;
    const id=img.getAttribute('src').match(/images\/([A-Z0-9]+)\.png$/)?.[1];
    if(id){img.src='https://bsymntn.com/img/card/'+id+'.png';return}
    const fallback=document.createElement('span');
    fallback.className=img.classList.contains('detail-art')?'face text-face detail-art':'face text-face';
    fallback.textContent=img.alt;
    img.replaceWith(fallback);
  },true);

  function clockLabel(ms){
    const n=Math.ceil(Math.max(0,ms)/1000);
    return [Math.floor(n/60),n%60].map(x=>String(x).padStart(2,'0')).join(':');
  }
  function stopTurnTimer(){
    clearInterval(turnTimer);turnTimer=null;
    ['#timer','#compactTimer','#dialogTimer'].forEach(id=>setText(id,'--:--'));
    $('#timeBar').style.width='0%';
    document.body.classList.remove('time-low');
  }
  function startClock(s){
    if(s.status!=='playing'||connectionLost)return stopTurnTimer();
    // The server alone advances the turn. Local clock skew cannot end a turn.
    const left=s.turnRemainingMs??Math.max(0,s.turnDeadline-(s.serverNow||Date.now()));
    turnDeadline=performance.now()+left;
    function tick(){
      const ms=s.paused?left:Math.max(0,turnDeadline-performance.now());
      const label=clockLabel(ms);
      ['#timer','#compactTimer','#dialogTimer'].forEach(id=>setText(id,label));
      $('#timeBar').style.width=Math.min(100,ms/(state.turnLimitMs||120000)*100)+'%';
      document.body.classList.toggle('time-low',!s.paused && ms<=15000);
    }
    clearInterval(turnTimer);
    turnTimer=s.paused?null:setInterval(tick,250);
    tick();
  }
  function printedSkills(c){
    return [1,2].map(i=>({index:i,name:c['skill'+i+'_name'],damage:c['skill'+i+'_damage'],
      text:c['skill'+i+'_text']})).filter(s=>s.name);
  }
  function details(c,u){
    if(!c?.card_id)return '<p>裏向きのカードです。</p>';
    const cardKind=category(c);
    const info=[cardKind==='虫'?(u?.color||c.color)+'の虫':cardKind+'カード','コスト '+(c.playCost??c.cost)];
    if(cardKind==='虫') info.push('HP '+(u?u.hp+' / '+u.maxHp:c.hp));
    if(u && u.ownerId===state.turn)info.push('このターンの攻撃 '+(u.turnAttacks??u.attacks)+'回');
    let html='<section class="card-detail"><small>'+escapeText(info.join('　'))+'</small><h3>'+
      escapeText(c.name)+(u?' <small>#'+escapeText(u.instanceId)+'</small>':'')+'</h3>';
    if(u?.statuses?.length)html+='<p class="status-list">'+u.statuses.map(escapeText).join(' ／ ')+'</p>';
    if(c.spell_text)html+='<p>'+escapeText(c.spell_text)+'</p>';
    const all=printedSkills(c);
    for(const extra of u?.skills||[]) if(!all.some(s=>s.index===extra.index))all.push(extra);
    for(const skill of all){
      const active=u?.skills?.find(s=>s.index===skill.index);
      const passive=/^[＜<]/.test(skill.name);
      const number=active?.power??active?.damage??skill.damage;
      html+='<div class="tech"><b>'+escapeText(skill.name)+'</b><strong>'+
        (passive?(u?.inactivePassives?.includes(skill.index)?'特性無効':'特性'):escapeText(number))+'</strong></div>';
      if(skill.text)html+='<p>'+escapeText(active?.text===''?'技の効果は無効です。':skill.text)+'</p>';
      if(active?.once)html+='<small>'+(active.used?'使用済み':'1度だけ使用可能')+'</small>';
      if(active?.error&&u?.ownerId===playerId)html+='<small>'+escapeText(active.error)+'</small>';
    }
    if(u?.equipment?.length){
      html+='<h4>装着中の強化カード</h4>';
      for(const eq of u.equipment) html+='<div class="attached"><b>'+escapeText(eq.name)+'</b><p>'+escapeText(eq.spell_text)+'</p></div>';
    }
    if(c.supported===false||c.error)html+='<p class="caution">'+escapeText(c.error||'この効果は未対応です')+'</p>';
    return html+'</section>';
  }
  const waiting=s=>s.prompt || s.waitingForChoice;
  function canAct(phase){
    return !connectionLost && state?.status==='playing' && !state.paused && state.turn===playerId &&
      !waiting(state) && (!phase || (state.phase||state.you.phase)===phase);
  }
  function updateLog(list,scroller=list){
    const first=list.firstElementChild;
    const added=first ? state.log.findIndex(x=>x.id===Number(first.dataset.entry)) : -1;
    if(added===0)return;
    const entries=added<0?state.log:state.log.slice(0,added);
    const markup=entries.map(x=>'<div data-entry="'+escapeText(x.id)+'"><time>'+escapeText(x.time)+
      '</time><span>'+escapeText(x.message)+'</span></div>').join('');
    if(added<0){
      list.innerHTML=markup;
      scroller.scrollTop=0;
      return;
    }
    // Follow the latest entry at the top. While reading older messages,
    // compensate for the actual height of the new, possibly wrapped lines.
    const top=scroller.scrollTop;
    const before=first.offsetTop;
    list.insertAdjacentHTML('afterbegin',markup);
    while(list.childElementCount>state.log.length)list.lastElementChild.remove();
    scroller.scrollTop=top>1?top+first.offsetTop-before:0;
  }
  function updateLogDialog(){
    updateLog($('#expandedLog'),$('#dialogBody'));
    setText('#dialogKind','新しい順　・　'+state.log.length+'件');
    $('#downloadLog').disabled=!state.log.length;
  }
  function downloadFile(container,blob,filename){
    const link=document.createElement('a');
    let url;
    try{
      url=URL.createObjectURL(blob);
      link.href=url;
      link.download=filename;
      link.hidden=true;
      container.append(link);
      link.click();
    }finally{
      link.remove();
      // Allow the browser to start reading the file before releasing it.
      if(url)setTimeout(()=>URL.revokeObjectURL(url),10000);
    }
  }
  function downloadLog(){
    if(!currentDialog?.logView || !state.log.length)return;
    setText('#dialogError','');
    try{
      const file=BattleLog.textFile(state);
      // A UTF-8 signature keeps Japanese readable in older Windows editors.
      const blob=new Blob(['\uFEFF',file.text],{type:'text/plain;charset=utf-8'});
      downloadFile(dialog,blob,file.filename);
    }catch{
      setText('#dialogError','対戦ログを保存できませんでした。ブラウザのダウンロード設定を確認してください。');
    }
  }
  function closeDialog(){
    if(dialog.open)dialog.close();
    dialog.classList.remove('pile-view','choice-view');
    currentDialog=null;sending=false;
  }
  function openDialog({title,kind='',body='',submit='',skip,run,required=false,logView=false,pileView=false,choices,preferred,hint}){
    closeDialog();
    currentDialog={run,skip,required,logView,pileView};
    dialog.classList.toggle('pile-view',pileView);
    setText('#dialogTitle',title);setText('#dialogKind',kind);setText('#dialogError','');
    $('#dialogBody').innerHTML=choices?
      '<div id="choiceList">'+body+'<div id="effectChoices"></div></div>'+
      '<aside id="choicePreview" tabindex="0" aria-label="カード詳細" aria-live="polite" hidden></aside>':body;
    if(choices)renderChoices(choices,preferred,hint);
    $('#dialogBody').scrollTop=0;
    $('#dialogBody').tabIndex=logView?0:-1;
    $('#latestDialogLog').hidden=!logView;
    $('#downloadLog').hidden=!logView;
    $('#applyEffect').hidden=!submit;$('#applyEffect').disabled=false;
    setText('#applyEffect',submit);
    $('#declineEffect').hidden=!skip;$('#declineEffect').disabled=false;
    $('#closeDialog').hidden=required;
    dialog.showModal();
  }
  $('#closeDialog').onclick=()=>{ if(!currentDialog?.required)closeDialog(); };
  dialog.addEventListener('cancel',e=>{
    if(currentDialog?.required||sending)e.preventDefault();
    else {dialog.classList.remove('pile-view','choice-view');currentDialog=null;}
  });
  function transmit(action,extra){
    if(sending||connectionLost||state?.paused)return;
    sending=true;
    $('#applyEffect').disabled=true;$('#declineEffect').disabled=true;
    send(action,extra);
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(!currentDialog?.run || sending)return;
    const v=Object.create(null);
    for(const [key,value] of new FormData(form)) if(value!=='')v[key]=value;
    currentDialog.run(v);
  };
  $('#declineEffect').onclick=()=>currentDialog?.skip?.();
  // Only resolve cards visible in this player's snapshot. A value can be a
  // post-play hand index or a blind choice, so never use it to index a pile.
  function choiceTarget(o,units){
    const unit=units.get(o.unitId??o.value);
    const player=[state.you,state.opponent].find(p=>p.id===(o.ownerId??unit?.ownerId));
    if(!player || (o.unitId&&!unit) || (unit&&unit.ownerId!==player.id))return null;
    const enemy=player===state.opponent;
    const cards=[];
    if(unit)cards.push({card:unit.card,unit,zone:'場'});
    if(o.cardId){
      const name={hand:'手札',discard:'捨て札',feed:'エサ',equipment:'強化カード'}[o.zone];
      if(!name || (enemy && o.zone==='hand'))return null;
      const zone=o.zone==='equipment'?unit?.equipment:player[o.zone];
      const card=zone?.find(c=>!c.faceDown && c.card_id===o.cardId);
      if(!card)return null;
      cards.push({card:{...card,error:null,supported:true,playCost:card.cost},zone:name});
    }
    if(!cards.length)return null;
    const location=(enemy?'相手の':'自分の')+cards.map(c=>c.zone).join(' ＋ ');
    const caption=unit&&!o.cardId?unit.card.name:o.label;
    const stats=unit?'#'+unit.instanceId+' ・ HP '+unit.hp+' / '+unit.maxHp:'';
    return {cards,enemy,location,caption,stats};
  }
  function renderChoices(choices,preferred={},hint=''){
    const units=new Map([...state.you.field,...state.opponent.field].map(u=>[u.instanceId,u]));
    const targets=[];
    const markup=choices.map(ch=>{
      const opts=ch.options||[], key=escapeText(ch.key);
      if(ch.optional && !opts.length)return '';
      const selectedValue=opts.some(o=>o.value===preferred[ch.key])?preferred[ch.key]:(!ch.optional && opts.length===1?opts[0].value:null);
      const hasOptions=opts.length>0;
      const candidates=opts.map(o=>choiceTarget(o,units));
      if(hasOptions && candidates.every(Boolean)){
        const radio='<input type="radio" name="'+key+'" ';
        const skip=ch.optional?'<label class="target-none">'+radio+'value=""'+(selectedValue==null?' checked':'')+'>選択しない</label>':'';
        const tiles=opts.map((o,i)=>{
          const t=candidates[i];
          targets.push(t);
          return '<label class="target-card'+(t.enemy?' enemy':'')+'"><span class="target-location">'+
            radio+'value="'+escapeText(o.value)+'"'+(ch.optional?'':' required')+(o.value===selectedValue?' checked':'')+
            ' aria-controls="choicePreview">'+escapeText(t.location)+'</span>'+
            '<span class="target-art" aria-hidden="true">'+t.cards.map(({card})=>'<span>'+face(card)+'</span>').join('')+'</span>'+
            '<b>'+escapeText(t.caption)+'</b>'+(t.stats?'<small>'+escapeText(t.stats)+'</small>':'')+'</label>';
        }).join('');
        return '<fieldset class="target-group"><legend>'+escapeText(ch.label)+(ch.optional?'（任意）':'')+
          '</legend>'+skip+'<div class="target-grid'+(candidates.some(t=>t.cards.length>1)?' paired':'')+'">'+tiles+'</div></fieldset>';
      }
      let html='<label class="effect-choice"><span>'+escapeText(ch.label)+(ch.optional?'（任意）':'')+'</span>';
      html+='<select name="'+key+'" '+(ch.optional?'':'required')+'>';
      html+='<option value="">'+(ch.optional?'選択しない':hasOptions?'選択してください':'対象がありません')+'</option>';
      for(const o of opts){
        html+='<option value="'+escapeText(o.value)+'"'+(String(o.value)===String(selectedValue)?' selected':'')+'>'+escapeText(o.label)+'</option>';
      }
      return html+'</select></label>';
    }).join('');
    $('#effectChoices').innerHTML=(hint?'<p class="target-hint">'+escapeText(hint)+'</p>':'')+markup;
    dialog.classList.toggle('choice-view',targets.length>0);
    const preview=$('#choicePreview');
    preview.hidden=!targets.length;
    preview.innerHTML='';
    if(!targets.length)return;
    let active=null;
    function inspect(t,first=t.cards[0]){
      if(active===first)return;
      active=first;
      const ordered=[first,...t.cards.filter(c=>c!==first)];
      preview.innerHTML=ordered.map(({card,unit})=>'<div class="choice-detail">'+face(card,'detail-art')+details(card,unit)+'</div>').join('');
      preview.scrollTop=0;
    }
    let selected;
    $$('#effectChoices .target-card').forEach((label,i)=>{
      const input=label.querySelector('input'), t=targets[i];
      if(input.checked && !selected)selected=t;
      label.onmouseenter=label.onclick=input.onfocus=input.onchange=()=>{
        if(!t.cards.includes(active))inspect(t);
      };
      if(t.cards.length>1){
        label.querySelectorAll('.target-art span').forEach((art,j)=>art.onmouseenter=art.onclick=()=>inspect(t,t.cards[j]));
      }
    });
    inspect(selected||targets[0]);
  }
  function showPrompt(prompt){
    // Explain territory reactions using only cards already visible to this
    // player. Hand costs for an ordinary play do not apply to the reaction.
    const drawn=state.you.hand.find(c=>prompt.title.startsWith(c.name+' ・ '));
    let explanation='';
    if(drawn){
      const printed={...drawn,error:null,playCost:drawn.cost};
      explanation='<div class="preview">'+face(printed)+details(printed)+'</div>';
    } else {
      const texts=[...state.you.field,...state.opponent.field].flatMap(u=>printedSkills(u.card))
        .filter(s=>s.name.replace(/[＜＞]/g,'')===prompt.title && s.text).map(s=>s.text);
      if(new Set(texts).size===1)explanation='<p class="effect-explanation">'+escapeText(texts[0])+'</p>';
    }
    openDialog({
      title:prompt.title,kind:(drawn?'縄張りから引いたカード　・　':'')+(prompt.optional?'任意効果':'効果の処理'),required:true,
      body:explanation,choices:prompt.choices,
      submit:prompt.optional?'発動する':'決定',
      run:v=>transmit('resolveChoice',{...v,promptId:prompt.id}),
      skip:prompt.optional ? ()=>transmit('resolveChoice',{promptId:prompt.id,skip:true}):null
    });
  }
  function showPlay(c){
    if(!c||!canAct('main'))return;
    const label={虫:'場に出す',術:'術を使う',強化:'強化する'}[category(c)];
    if(c.error||c.supported===false)return toast(c.error||'未対応の効果です');
    openDialog({
      title:c.name,kind:category(c)+'カード　・　残り '+state.you.energy+' コスト',
      body:'<div class="preview">'+face(c)+details(c)+'</div>',choices:c.choices,
      submit:label,run:v=>transmit('playCard',{...v,cardId:c.card_id,handIndex:c.handIndex})
    });
  }
  function showAttack(u,preferredTarget){
    if(!u||!canAct('main'))return;
    const skills=u.skills||[], available=s=>s.supported!==false&&!s.error;
    const first=skills.find(s=>available(s)&&s.choices?.some(c=>c.key==='targetId'&&c.options.some(o=>o.value===preferredTarget)))||skills.find(available);
    if(!first)return toast(skills[0]?.error||'この虫は攻撃できません');
    const list=skills.map(s=>'<label class="skill-option"><input type="radio" name="skillIndex" required value="'+s.index+
      '" '+(available(s)?'':'disabled ')+(s===first?'checked':'')+'><span><b>'+escapeText(s.name)+
      '</b><strong>攻撃力 '+escapeText(s.power??s.damage)+'</strong><small>'+escapeText(s.text||'')+'</small>'+
      (s.error?'<small class="caution">'+escapeText(s.error)+'</small>':'')+'</span></label>').join('');
    const preferred={targetId:preferredTarget};
    function hint(s){
      if(s.choices?.some(c=>c.key==='targetId'))return '';
      return s.name==='盲目攻撃'&&state.opponent.field.length>1?
        '相手が攻撃対象を選びます。':s.selfDestruct?'技の効果を処理します。':'相手プレイヤーに直接攻撃します。';
    }
    openDialog({
      title:u.card.name+'　#'+u.instanceId,kind:'攻撃する技を選択',
      body:list,choices:first.choices||[],preferred,hint:hint(first),submit:'攻撃する',
      run:v=>transmit('attack',{...v,attackerId:u.instanceId,skillIndex:Number(v.skillIndex)})
    });
    $$('#dialogBody input[name=skillIndex]').forEach(r=>r.onchange=()=>{
      const skill=skills.find(s=>s.index===Number(r.value));
      renderChoices(skill.choices||[],preferred,hint(skill));
    });
  }

  function showDetails(c,u){
    if(!c?.card_id)return;
    openDialog({title:c.name,kind:'カード詳細',body:'<div class="preview">'+face(c)+details(c,u)+'</div>'});
  }
  function showPiles(){
    if(!state||waiting(state))return;
    openDialog({title:'捨て札',kind:'DISCARD',pileView:true,body:
      '<div id="pileList" tabindex="0" aria-label="両プレイヤーの捨て札"></div>'+
      '<aside id="pilePreview" tabindex="0" aria-label="カード詳細" aria-live="polite"></aside>'});
    updatePiles();
  }
  function updatePiles(){
    const players=[state.you,state.opponent], list=$('#pileList'), preview=$('#pilePreview');
    const main=canAct('main'), canRevive=state.you.canRevive && state.you.energy>=6;
    // Keep focus, scroll and images in place during unrelated opponent moves.
    const key=JSON.stringify([main,canRevive,...players.map(p=>p.discard.map(c=>c.faceDown?null:c.card_id))]);
    if(currentDialog.pileKey===key)return;
    currentDialog.pileKey=key;
    const scroll=list.scrollTop, cards=new Map(), previous=currentDialog.inspected;
    const focused=document.activeElement?.dataset?.inspect;
    list.innerHTML=players.map((p,side)=>{
      const rows=p.discard.map((c,index)=>{
        if(c.faceDown || !c.card_id)return '<div class="pile-entry pile-hidden">'+
          '<span class="territory-back"></span><span>裏向き</span></div>';
        // Duplicate cards have distinct positions. Revive uses the original
        // index in our pile, including any face-down cards before it.
        const slot=side+':'+index;
        cards.set(slot,c);
        const revive=side===0 && main && [c.skill1_name,c.skill2_name].includes('＜奈落復活＞');
        return '<div class="pile-entry"><button type="button" data-inspect="'+slot+
          '" aria-controls="pilePreview" aria-label="'+escapeText(c.name)+'" title="'+escapeText(cardSummary(c))+'">'+face(c)+
          '<span class="pile-name">'+escapeText(c.name)+'</span></button>'+
          (revive?'<button type="button" data-revive="'+index+'"'+(canRevive?'':' disabled')+
            '>奈落復活 ・ 6</button>':'')+'</div>';
      }).join('');
      return '<section class="pile-group"><h3><span>'+(side?'相手':'あなた')+'</span>'+
        escapeText(p.name)+'<small>'+p.discard.length+'枚</small></h3>'+
        (rows?'<div class="pile-grid">'+rows+'</div>':'<p>捨て札はありません</p>')+'</section>';
    }).join('');
    list.scrollTop=scroll;
    let active=null;
    function inspect(button){
      if(button===active)return;
      const slot=button.dataset.inspect, card=cards.get(slot);
      active?.removeAttribute('aria-current');
      active=button;
      active.setAttribute('aria-current','true');
      currentDialog.inspected={slot,id:card.card_id};
      preview.innerHTML=face(card,'detail-art')+details(card);
      preview.scrollTop=0;
    }
    const buttons=$$('#pileList [data-inspect]');
    for(const b of buttons)b.onmouseenter=b.onfocus=b.onclick=()=>inspect(b);
    // Removing an earlier discard can shift a card to a different index.
    // Prefer the same copy, then the same card in the same player's pile.
    const matches=previous ? buttons.filter(b=>b.dataset.inspect[0]===previous.slot[0] &&
      cards.get(b.dataset.inspect).card_id===previous.id) : [];
    const initial=matches.find(b=>b.dataset.inspect===previous.slot)||matches[0]||buttons[0];
    if(initial){
      const top=preview.scrollTop;
      if(focused!=null)initial.focus({preventScroll:true});
      inspect(initial);
      if(matches.length)preview.scrollTop=top;
    }else{
      currentDialog.inspected=null;
      preview.innerHTML='<p>表示できるカードはありません</p>';
    }
    $$('#pileList [data-revive]').forEach(b=>b.onclick=()=>transmit('revive',{index:Number(b.dataset.revive)}));
  }
  function attackBadge(u,enemy){
    if(state.status==='playing' && u.statuses?.includes('次のターン攻撃不可'))return ['blocked','次ターン封印'];
    if(state.status==='playing' && u.statuses?.includes('攻撃不可'))return ['blocked','攻撃不可'];
    if((u.turnAttacks??u.attacks)>0){
      if(u.canAttackAgain)return ['again','再攻撃可'];
      return ['spent','攻撃済'];
    }
    if(state.status!=='playing' || u.ownerId!==state.turn)return ['',''];
    if(!enemy && canAct('main') && !u.canAttack)return ['blocked','攻撃不可'];
    return [u.canAttack?'ready':'idle','未攻撃'];
  }
  function fieldMarkup(u,enemy){
    const [status,label]=attackBadge(u,enemy);
    const badge=label?'<span class="attack-badge">'+label+'</span>':'';
    const title=[cardSummary(u.card),label].filter(Boolean).join('\n');
    return '<button type="button" data-unit="'+escapeText(u.instanceId)+'" class="battle-piece field-card'+
      (enemy?' enemy-card':'')+(u.canAttack?' ready-unit':'')+'" data-attack="'+status+'" title="'+escapeText(title)+'">'+
      face(u.card)+'<span class="unit-id">#'+escapeText(u.instanceId)+'</span>'+
      '<span class="field-info"><b>'+escapeText(u.color)+'</b> '+u.hp+(u.equipment.length?' ◆'+u.equipment.length:'')+'</span>'+badge+'</button>';
  }
  function drawSide(p,enemy){
    const key=enemy?'opponent':'player', half=$('.'+key+'-half');
    const name=enemy?p.name:'あなた';
    setText('#'+key+'Avatar',avatarText(p.name));
    setText('#'+key+'FieldTitle',name+'の場');
    setText('#'+key+'FieldCount',p.field.length+'体'+(p.hiddenCount?'　裏 '+p.hiddenCount:''));
    setText('#'+key+'TerritoryLabel',name+'の縄張り');
    setText('#'+key+'TerritoryCount',p.territoryCount);
    setText('#'+key+'DeckCount',p.deckCount);
    setText('#'+key+'DiscardCount',p.discard.length);
    setText('#'+key+'TurnLabel',(state.turn===p.id&&state.status==='playing'?'▶ ':'')+name+'（'+(p.id===state.firstPlayerId?'先攻':'後攻')+'）');
    half.querySelector('.territory-cards').innerHTML=backs(p.territoryCount);
    const field=half.querySelector('.rules-field-row');
    field.innerHTML=p.field.map(u=>fieldMarkup(u,enemy)).join('')+
      Array(Math.max(0,4-p.field.length)).fill('<div class="rules-empty"></div>').join('');
    field.querySelectorAll('[data-unit]').forEach((el,i)=>{
      const u=p.field[i];
      el.onclick=()=>{
        if(enemy && selectedAttacker && canAct('main')){
          showAttack(selectedAttacker,u.instanceId);return;
        }
        select({card:u.card,unit:u,enemy,el});
      };
    });
    const feed=half.querySelector('.feed-cards');
    feed.innerHTML=p.feed.map(c=>'<button type="button" class="battle-piece feed-piece" '+(c.faceDown?'disabled':'')+
      ' title="'+escapeText(c.name)+'">'+face(c)+'</button>').join('');
    feed.querySelectorAll('button').forEach((el,i)=>el.onclick=()=>showDetails(p.feed[i]));
  }
  function select(item){
    if(selected?.el===item.el){showDetails(item.card,item.unit);return}
    selected=item;
    selectedCard=item.hand ? item.card : null;
    selectedAttacker=!item.enemy && item.unit ? item.unit : null;
    $$('.battle-piece.chosen').forEach(el=>el.classList.remove('chosen'));
    item.el.classList.add('chosen');
    controls();
    if(item.enemy && matchMedia('(max-width:1100px)').matches)showDetails(item.card,item.unit);
  }
  function controls(){
    const setPhase=canAct('set'), mainPhase=canAct('main'), s=state;
    const c=selectedCard;
    $('#feedBtn').disabled=!setPhase || !c;
    $('#mainPhaseBtn').disabled=!setPhase;
    $('#endTurnBtn').disabled=!canAct();
    $('#attackBtn').disabled=!mainPhase || !selectedAttacker?.canAttack;
    $('#summonBtn').disabled=!mainPhase || !c || c.supported===false || !!c.error;
    $('#inspectBtn').disabled=!selected;
    $('#quitBtn').disabled=connectionLost || s.paused || s.status!=='playing';
    $('#aiBackBtn').disabled=connectionLost;
    setText('#summonBtn',c?({虫:'場に出す',術:'術を使う',強化:'強化する'}[category(c)]+' ・ '+c.playCost+(c.variableCost?'*':'')):'カードを使う');
    const reason=selectedAttacker?.skills?.find(x=>x.error)?.error;
    const hint=connectionLost?'再接続中です':s.paused?'相手の再接続を待っています':s.status==='finished'?'対戦終了':
      s.prompt?'効果を選択してください':
      s.aiSeat!=null && (s.waitingForChoice || s.turn===s.aiSeat)?'AIが考えています…':
      s.waitingForChoice?'相手が効果を選択中です':
      !canAct()?'相手の操作を待っています':setPhase?'エサを1枚置くか、メインフェーズへ進めます':
      c?(c.error||(c.variableCost?'* 対象や支払い方法によりコストが変わります':c.name+' ・ '+category(c))):
      selectedAttacker?(selectedAttacker.canAttack?'「技で攻撃」または相手の虫を選択':reason||'この虫は攻撃できません'):
      '手札か、自分の場の虫を選択してください';
    setText('#moveHint',hint);
    const panel=$('#detailPanel');
    panel.innerHTML=selected?face(selected.card,'detail-art')+details(selected.card,selected.unit):
      '<p class="panel-heading">カード詳細</p><p class="panel-tip">手札や場のカードを選ぶと、技や効果、強化の内容を確認できます。</p>'+
      '<div class="tip-box"><div><b>色の相性</b><p>赤 → 緑　緑 → 青　青 → 赤</p><p>相手の弱点を突くとダメージは2倍です。</p></div></div>';
  }
  // Warn before leaving even though the seat can be reclaimed temporarily.
  function confirmMatchExit(event){
    event.preventDefault();
    event.returnValue=true;
  }
  function protectMatch(active){
    document.documentElement.classList.toggle('match-active',active);
    if(active)window.addEventListener('beforeunload',confirmMatchExit);
    else window.removeEventListener('beforeunload',confirmMatchExit);
  }
  function render(s){
    if(!connectionLost)audio?.update(state,s);
    if(connectionLost || state?.status!==s.status)protectMatch(s.status==='playing');
    connectionLost=false;
    rememberMatch(s.status==='playing'?seatToken:null);
    if(s.paused)waitForOpponent(s);
    else hideReconnect();
    state=s;
    const aiFinished=s.status==='finished' && s.aiSeat!=null;
    $('#aiBackBtn').hidden=!aiFinished;
    $('#compactTimer').hidden=aiFinished;
    const readingLog=currentDialog?.logView && dialog.open && s.status==='playing' && !s.paused && !s.prompt;
    const readingPiles=currentDialog?.pileView && dialog.open && !sending && s.status==='playing' &&
      !s.paused && !s.prompt && s.turn!==playerId;
    if(!readingLog && !readingPiles)closeDialog();
    selected=selectedCard=selectedAttacker=null;
    if(s.status==='waiting'){stopTurnTimer();updateLobby();return}
    closeLobby();
    const me=s.you, op=s.opponent, mine=s.turn===playerId, playing=s.status==='playing';
    const first=s.firstPlayerId===playerId, current=mine?me:op;
    const no=String(s.turnNumber).padStart(2,'0');
    const result=s.winner===null?'引き分け':s.winner===playerId?'勝利！':'敗北';
    const phase=(s.phase||current.phase)==='main'?'メインフェーズ':'セットフェーズ';
    setText('#roomId',s.roomId);
    setText('#opponentName',op.name);
    setText('#opponentProfile',s.aiSeat!=null?(deckLabels.ai||s.lobby.opponent.deckName):'対戦相手');
    $('#aiLevelLabel').hidden=s.aiSeat==null;
    if(s.aiSeat!=null)setText('#aiLevelLabel','強さ　'+LobbyStorage.aiDifficulties[s.aiDifficulty??'normal']);
    setText('#opponentRole',first?'後攻':'先攻');
    setText('#playerNameDisplay',me.name);setText('#playerRoleDisplay',first?'先攻':'後攻');
    setText('#firstPlayerLabel','先攻　'+(first?me:op).name+'　／　後攻　'+(first?op:me).name);
    setText('#turnNo',no);setText('#turnDividerNo','第 '+no+' ターン');
    setText('#turnOwnerText',playing?current.name+'のターン':result);
    setText('#turnAvatar',avatarText(current.name));
    setText('#phaseLabel',playing?phase:'対戦終了');
    setText('#turnHeading',s.paused?'対戦を一時停止中':playing?(s.waitingForChoice?'相手が効果を選択中':mine?'あなたのターン':op.name+'のターン'):result);
    setText('#enemyLifeText',op.territoryCount+'枚');
    $('#enemyLifeBar').style.width=Math.min(100,100*op.territoryCount/6)+'%';
    setText('#opponentHandLabel',op.name+'の手札');
    setText('#opponentHandCount',op.handCount+'枚');
    setText('#opponentFeedCount',op.feed.length+'枚');
    setText('#energyText',me.feed.length+'枚 ・ '+me.energy+' コスト');
    setText('#activeDeckName',deckLabels.you||s.lobby.you.deckName);
    setText('#activeDeckMeta','山札 '+me.deckCount+'枚 ・ エサ '+me.feed.length+'枚');
    setText('#handCount',me.hand.length+'枚');
    drawSide(me,false);drawSide(op,true);
    $('#hand').innerHTML=me.hand.map(c=>'<button type="button" class="battle-piece hand-card" data-card-id="'+
      escapeText(c.card_id)+'" title="'+escapeText(cardSummary(c))+'">'+face(c)+'<span>'+
      escapeText(category(c))+' ・ '+c.playCost+'</span></button>').join('');
    $$('#hand .hand-card').forEach((el,i)=>el.onclick=()=>select({card:me.hand[i],hand:true,el}));
    setText('#logCount',s.log.length+'件');
    updateLog($('#battleLog'));
    if(readingLog)updateLogDialog();
    if(readingPiles)updatePiles();
    startClock(s);controls();
    if(s.prompt && !s.paused)showPrompt(s.prompt);
  }

  $('#inspectBtn').onclick=()=>{ if(selected)showDetails(selected.card,selected.unit); };
  $('#pilesBtn').onclick=showPiles;
  $('#latestLog').onclick=()=>{$('#battleLog').scrollTop=0};
  $('#latestDialogLog').onclick=()=>{$('#dialogBody').scrollTop=0};
  $('#downloadLog').onclick=downloadLog;
  $('#showLog').onclick=()=>{
    if(!state)return;
    openDialog({title:'対戦ログ',logView:true,body:'<div class="battle-log" id="expandedLog"></div>'});
    updateLogDialog();
  };
  $('#quitBtn').onclick=()=>openDialog({title:'降参しますか？',kind:'対戦終了',body:'<p>対戦相手の勝利になります。</p>',submit:'降参する',run:()=>transmit('surrender')});
  $('#aiBackBtn').onclick=()=>send('returnLobby');
  $('#feedBtn').onclick=()=>{if(canAct('set')&&selectedCard)send('setFeed',{cardId:selectedCard.card_id})};
  $('#mainPhaseBtn').onclick=()=>{if(canAct('set'))send('startMain')};
  $('#summonBtn').onclick=()=>showPlay(selectedCard);
  $('#attackBtn').onclick=()=>showAttack(selectedAttacker);
  $('#endTurnBtn').onclick=()=>{if(canAct())send('endTurn')};

  let retryTimer, watchdog, pauseTicker, attempts=0, away=false, stopped=false;
  function reconnectNotice(title,message,mode){
    clearInterval(pauseTicker);
    setText('#reconnectTitle',title);
    setText('#reconnectMessage',message);
    $('#retryConnection').hidden=mode!=='retry';
    $('#returnLobby').hidden=mode!=='stop';
    $('#reconnectClock').hidden=mode!=='wait';
    $('#reconnectPanel').hidden=false;
  }
  function hideReconnect(){
    clearInterval(pauseTicker);
    $('#reconnectPanel').hidden=true;
    setText('#networkStatus','接続中');
  }
  function waitForOpponent(s){
    setText('#networkStatus','一時停止中');
    reconnectNotice('相手の再接続を待っています','ターンの残り時間は止まっています。','wait');
    const deadline=performance.now()+s.reconnectDeadline-s.serverNow;
    const tick=()=>setText('#reconnectClock',clockLabel(deadline-performance.now()));
    tick();
    pauseTicker=setInterval(tick,250);
  }
  function dropSocket(){
    clearTimeout(retryTimer);
    clearTimeout(watchdog);
    const old=ws;
    ws=null;
    if(old && old.readyState<2)old.close();
  }
  function lost(reason){
    dropSocket();
    connectionLost=true;
    protectMatch(false);
    closeDialog();
    stopTurnTimer();
    if(state && state.status!=='waiting')controls();
    else if($('#readyBtn')){
      $('#readyBtn').disabled=true;
      $('#aiBtn').disabled=true;
      $('#aiDeckSelect').disabled=true;
      $('#aiDifficulty').disabled=true;
      $('#turnMinutes').disabled=true;
    }
    if(reason){
      stopped=true;
      rememberMatch(null);
      setText('#networkStatus','未接続');
      reconnectNotice('接続できませんでした',reason,'stop');
      return;
    }
    setText('#networkStatus','再接続中');
    reconnectNotice('再接続中…',resumeToken?'接続が戻ると対戦を再開します。':'サーバーへの接続を再試行しています。','retry');
    const delay=Math.min(5000,600 * 2**Math.min(attempts,4));
    attempts++;
    retryTimer=setTimeout(connect,delay);
  }
  function connect(){
    if(away || stopped)return;
    dropSocket();
    const url=(location.protocol==='https:'?'wss':'ws')+'://'+location.host;
    const token=resumeToken;
    if(token)reconnectNotice('対戦に再接続中…','席と対戦状況を確認しています。','retry');
    const socket=ws=new WebSocket(url+(token?'/resume':'/'));
    let rejection='';
    watchdog=setTimeout(()=>lost(),8000);
    socket.onopen=()=>{
      if(socket!==ws)return;
      if(token)send('resume',{token});
      else send('join',{name:playerName});
    };
    socket.onmessage=event=>{
      if(socket!==ws)return;
      const m=JSON.parse(event.data);
      // The server sends heartbeats every 10s, including during a pause.
      clearTimeout(watchdog);
      watchdog=setTimeout(()=>lost(),30000);
      if(m.type==='welcome'){
        playerId=m.playerId;
        seatToken=m.resumeToken;
        pendingMinutes=null;
      }else if(m.type==='state'||m.type==='match_started'){
        attempts=0;
        render(m.state);
      }else if(m.type==='error'){
        rejection=m.message;
        sending=false;
        if(dialog.open){
          setText('#dialogError',m.message);
          $('#applyEffect').disabled=false;$('#declineEffect').disabled=false;
        }else{toast(m.message);setText('#lobbyHint',m.message)}
      }
    };
    socket.onclose=event=>{
      if(socket!==ws)return;
      if(event.code===4001)return lost('別のタブで対戦が再開されました。');
      if(event.code===4003)return lost(rejection||'この席には接続できません。');
      lost();
    };
  }
  $('#retryConnection').onclick=connect;
  $('#returnLobby').onclick=()=>location.reload();
  window.addEventListener('online',()=>{if(connectionLost)connect()});
  window.addEventListener('offline',()=>{if(!away&&!stopped)lost()});
  // Release the socket when navigating away, including the back/forward
  // cache. A restored document can return without running this script again.
  window.addEventListener('pagehide',()=>{
    away=true;
    dropSocket();
    clearInterval(pauseTicker);
    closeDialog();
    stopTurnTimer();
  });
  window.addEventListener('pageshow',()=>{
    if(!away)return;
    away=false;
    if(!stopped){connectionLost=true;connect()}
  });
  updateLobby();
  fetch('mushi_cards/cards.json').then(r=>r.json()).then(d=>{
    catalog=d;deckIndex=DeckSearch.buildIndex(d);updateLobby();
    if($('#builderOverlay.show'))renderBuilder();
  }).catch(()=>toast('カードデータを読み込めません'));
  connect();
})();
