(function(){
  var $=function(s){return document.querySelector(s)}, $$=function(s){return Array.prototype.slice.call(document.querySelectorAll(s))};
  var toast=function(m){var t=$('#toast');if(!t)return;t.textContent=m;t.classList.add('show');clearTimeout(window.__mt);window.__mt=setTimeout(function(){t.classList.remove('show')},2400)};
  var ws=null, playerId=null, state=null, catalog=[], decks=[], currentDeck=null, deckIds=[], selectedCard=null, selectedAttacker=null;
  var turnTimer=null, turnTimerKey='', turnDeadline=0, turnTimerSentKey='';
  var TURN_LIMIT_MS=120000;
  var STORE='mushi-jinja-decks-v1';
  function send(action,extra){if(!ws||ws.readyState!==1){toast('サーバーに接続されていません');return}var x=extra||{};x.action=action;ws.send(JSON.stringify(x))}
  function image(c){return 'mushi_cards/images/'+c.card_id+'.png'}
  function cardMarkup(c,cls){return '<div class="insect-card '+(cls||'')+'" data-card-id="'+c.card_id+'"><div class="card-art"><img src="'+image(c)+'" alt="'+c.name+'" onerror="this.onerror=null;this.src=\'https://bsymntn.com/img/card/'+c.card_id+'.png\'"></div><div class="card-meta"><strong>'+c.name+'</strong><span>コスト '+(c.cost||0)+' · HP '+(c.hp||0)+'</span><small>'+(c.skill1_name||'')+' '+(c.skill1_damage||'')+'</small></div></div>'}
  function normalizeDeck(ids){var counts={};return (Array.isArray(ids)?ids:[]).filter(function(id){counts[id]=(counts[id]||0)+1;return counts[id]<=2}).slice(0,20)}
  function loadDecks(){try{decks=JSON.parse(localStorage.getItem(STORE)||'[]')}catch(e){decks=[]}decks=decks.map(function(d){return {id:d.id,name:d.name,cardIds:normalizeDeck(d.cardIds)}});currentDeck=decks[0]||null;deckIds=currentDeck?currentDeck.cardIds.slice():[]}
  function saveLocal(){localStorage.setItem(STORE,JSON.stringify(decks))}
  function lobby(){if($('#lobbyOverlay'))return;document.body.insertAdjacentHTML('beforeend','<div class="lobby-overlay" id="lobbyOverlay"><div class="lobby-card"><div class="lobby-kicker">MUSHI JINJA / ONLINE</div><h2>デッキを選んで対戦準備</h2><p class="lobby-lead">20枚のデッキを選び、両プレイヤーが準備完了すると対戦が始まります。</p><label class="lobby-label">プレイヤー名<input id="playerName" maxlength="16" value="蟲主"></label><div class="lobby-deck-row"><select id="deckSelect"></select><button class="secondary-btn" id="editDeckBtn">デッキを編集</button></div><div class="lobby-deck-summary" id="deckSummary"></div><div class="lobby-ready-state"><div><span class="ready-light" id="myReadyLight"></span><b id="myReadyText">あなた：未準備</b></div><div><span class="ready-light" id="opReadyLight"></span><b id="opReadyText">相手：接続待ち</b></div></div><button class="primary-btn lobby-start" id="readyBtn">このデッキで開始準備</button><small id="lobbyHint">デッキを作成するには「デッキを編集」を押してください。</small></div></div>');$('#editDeckBtn').onclick=openBuilder;$('#readyBtn').onclick=ready;$('#deckSelect').onchange=function(){currentDeck=decks.find(function(d){return d.id===this.value},this)||null;deckIds=currentDeck?currentDeck.cardIds.slice():[];updateLobby()}}
  function updateLobby(){lobby();var s=$('#deckSelect');s.innerHTML=decks.map(function(d){return '<option value="'+d.id+'">'+d.name+'（'+d.cardIds.length+'/20）</option>'}).join('')||'<option value="">デッキなし</option>';if(currentDeck)s.value=currentDeck.id;$('#deckSummary').textContent=currentDeck?currentDeck.name+' · '+deckIds.length+' / 20 枚':'保存されたデッキがありません';var ok=deckIds.length===20;$('#readyBtn').disabled=!ok||state&&state.lobby&&state.lobby.you.ready;if(state&&state.lobby){var me=state.lobby.you,op=state.lobby.opponent;$('#myReadyText').textContent='あなた：'+(me.ready?'準備完了':'未準備')+'（'+me.cardCount+'/20）';$('#opReadyText').textContent=op.ready?'相手：準備完了（'+op.cardCount+'/20）':'相手：接続待ち / 未準備';$('#myReadyLight').classList.toggle('ready',me.ready);$('#opReadyLight').classList.toggle('ready',op.ready);$('#lobbyHint').textContent=me.ready?'相手の準備完了を待っています。':'20枚のデッキを選んで準備完了を押してください。'}}
  function openBuilder(){if(!$('#builderOverlay')){document.body.insertAdjacentHTML('beforeend','<div class="builder-overlay" id="builderOverlay"><div class="builder-shell"><div class="builder-head"><div><span class="eyebrow">DECK BUILDER / LOCAL</span><h2>デッキを組む</h2></div><button class="round-btn" id="closeBuilder">×</button></div><div class="builder-toolbar"><input id="deckNameInput" placeholder="デッキ名" maxlength="24"><input id="cardSearch" placeholder="カード名・技名で検索"><select id="cardTypeFilter"><option value="all">すべて</option><option value="虫">虫カード</option><option value="術">術カード</option></select></div><div class="builder-body"><aside class="selected-deck"><div class="selected-title"><span>選択中のデッキ</span><b id="selectedCount">0 / 20</b></div><div id="selectedList" class="selected-list"></div><button class="primary-btn" id="saveDeckBtn">この内容を保存</button><small>カードをクリックで追加。選択済みカードをクリックすると1枚減ります。</small></aside><section class="catalog-panel"><div class="catalog-head"><span id="catalogCount">全カード</span><span>クリックで追加</span></div><div id="catalogGrid" class="catalog-grid"></div></section></div></div></div>');$('#closeBuilder').onclick=function(){deckIds=currentDeck?currentDeck.cardIds.slice():[];$('#builderOverlay').classList.remove('show');updateLobby()};$('#saveDeckBtn').onclick=saveDeck;$('#cardSearch').oninput=renderBuilder;$('#cardTypeFilter').onchange=renderBuilder}$('#builderOverlay').classList.add('show');$('#deckNameInput').value=currentDeck?currentDeck.name:'';renderBuilder()}
  function renderBuilder(){var q=(($('#cardSearch')||{}).value||'').toLowerCase(),ty=(($('#cardTypeFilter')||{}).value||'all'),counts={};deckIds.forEach(function(id){counts[id]=(counts[id]||0)+1});var list=catalog.filter(function(c){return (ty==='all'||c.card_type===ty)&&(!q||(c.name+' '+(c.name_ruby||'')+' '+(c.skill1_name||'')).toLowerCase().indexOf(q)>=0)});$('#selectedCount').textContent=deckIds.length+' / 20';$('#selectedList').innerHTML=Object.keys(counts).map(function(id){var c=catalog.find(function(x){return x.card_id===id});return c?'<button class="selected-card" data-remove="'+id+'"><span>'+c.name+'</span><b>×'+counts[id]+'</b></button>':''}).join('')||'<p class="empty-selection">まだカードがありません</p>';$('#catalogCount').textContent=list.length+' / '+catalog.length+' 枚';$('#catalogGrid').innerHTML=list.map(function(c){return '<button class="catalog-card '+(counts[c.card_id]?'in-deck':'')+'" data-add="'+c.card_id+'"><img src="'+image(c)+'" alt="'+c.name+'" onerror="this.onerror=null;this.src=\'https://bsymntn.com/img/card/'+c.card_id+'.png\'"><span>'+c.name+'</span>'+(counts[c.card_id]?'<b>×'+counts[c.card_id]+'</b>':'')+'</button>'}).join('');$$('[data-add]').forEach(function(el){el.onclick=function(){if(deckIds.length>=20)return toast('デッキは20枚までです');if(deckIds.filter(function(id){return id===el.dataset.add}).length>=2)return toast('同じカードは1デッキに2枚までです');deckIds.push(el.dataset.add);renderBuilder()}});$$('[data-remove]').forEach(function(el){el.onclick=function(){var i=deckIds.lastIndexOf(el.dataset.remove);if(i>=0)deckIds.splice(i,1);renderBuilder()}})}
  function saveDeck(){var name=(($('#deckNameInput')||{}).value||'').trim()||'マイデッキ';if(deckIds.length!==20)return toast('デッキは20枚にしてください');if(deckIds.some(function(id,i){return deckIds.indexOf(id)!==i&&deckIds.slice(0,i+1).filter(function(x){return x===id}).length>2}))return toast('同じカードは1デッキに2枚までです');var d={id:currentDeck?currentDeck.id:'deck-'+Date.now(),name:name,cardIds:deckIds.slice()};var i=decks.findIndex(function(x){return x.id===d.id});if(i>=0)decks[i]=d;else decks.push(d);currentDeck=d;saveLocal();$('#builderOverlay').classList.remove('show');updateLobby();toast('「'+name+'」を保存しました')}
  function ready(){if(!currentDeck||deckIds.length!==20){toast('20枚のデッキを先に保存してください');openBuilder();return}send('ready',{cardIds:deckIds,deckName:currentDeck.name,name:(($('#playerName')||{}).value||'蟲主').trim()})}
  // The lobby overlay is created on demand and its base CSS is visible. Remove it
  // completely when the match starts so a stale modal cannot cover the board.
  function closeLobby(){var o=$('#lobbyOverlay');if(o)o.remove()}
  function setText(sel,value){var el=$(sel);if(el)el.textContent=value}
  function avatarText(name,fallback){var value=(name||fallback||'?').trim();return value?value.slice(0,1):'?'}
  function backs(count){return Array(Math.max(0,Number(count)||0)).fill('<div class="territory-back"></div>').join('')}
  function stopTurnTimer(){if(turnTimer){clearInterval(turnTimer);turnTimer=null}turnTimerKey='';turnDeadline=0;turnTimerSentKey='';setText('#timer','--:--')}
  function refreshTurnTimer(s){
    if(!s||s.status!=='playing'){stopTurnTimer();return}
    var key=String(s.turnNumber||1)+'-'+String(s.turn);
    var remoteDeadline=Number(s.turnDeadline||0);
    if(turnTimerKey!==key){
      turnTimerKey=key;
      turnDeadline=remoteDeadline>0?remoteDeadline:Date.now()+TURN_LIMIT_MS;
      turnTimerSentKey='';
      if(turnTimer){clearInterval(turnTimer);turnTimer=null}
    }
    if(!turnTimer)turnTimer=setInterval(function(){
      if(!state||state.status!=='playing'||String(state.turnNumber||1)+'-'+String(state.turn)!==turnTimerKey){stopTurnTimer();return}
      var left=Math.max(0,turnDeadline-Date.now());
      var seconds=Math.ceil(left/1000);
      setText('#timer',String(Math.floor(seconds/60)).padStart(2,'0')+':'+String(seconds%60).padStart(2,'0'));
      if(left<=0&&state.turn===playerId&&turnTimerSentKey!==turnTimerKey){turnTimerSentKey=turnTimerKey;toast('時間切れ。ターンを終了します');send('endTurn')}
    },250);
    var initialLeft=Math.max(0,turnDeadline-Date.now()),initialSeconds=Math.ceil(initialLeft/1000);
    setText('#timer',String(Math.floor(initialSeconds/60)).padStart(2,'0')+':'+String(initialSeconds%60).padStart(2,'0'));
  }
  function render(s){
    state=s;
    if(s.status==='waiting'){stopTurnTimer();updateLobby();return}
    closeLobby();
    var me=s.you||{},op=s.opponent||{},myTurn=s.turn===playerId,first=s.firstPlayerId;
    var myRole=first==null?'':(first===me.id?'先攻':'後攻');
    var opRole=first==null?'相手':(first===op.id?'先攻':'後攻');
    var firstName=s.firstPlayerName||(first===me.id?me.name:op.name)||'決定中';
    var secondName=first===me.id?op.name:me.name;
    var turnNo=String(s.turnNumber||1).padStart(2,'0');
    var currentName=s.turn===me.id?me.name:op.name;
    var currentRole=s.turn===first?'先攻':'後攻';
    var phase=me.phase||(me.hasSetFeed?'main':'set');
    var isSetPhase=phase==='set',isMainPhase=phase==='main';
    setText('#opponentName',op.name||'相手');
    setText('#opponentProfile',opRole+' · オンライン');
    setText('#opponentRole',opRole);
    setText('#playerNameDisplay',me.name||'あなた');
    setText('#playerRoleDisplay',myRole+' · '+(myTurn?'あなたのターン':'相手のターン'));
    setText('#opponentAvatar',avatarText(op.name,'B'));
    setText('#playerAvatar',avatarText(me.name,'A'));
    setText('#firstPlayerLabel',first==null?'先攻：決定中':'先攻：'+firstName+' / 後攻：'+secondName);
    setText('#matchRound','第 '+turnNo+' ターン');
    setText('#turnNo',turnNo);
    setText('#turnDividerNo','第 '+turnNo+' ターン');
    setText('#turnOwnerText',(currentName||'対戦相手')+'のターン（'+currentRole+'）');
    setText('#turnAvatar',avatarText(currentName,s.turn===me.id?'A':'B'));
    setText('#opponentTurnLabel',(op.name||'相手')+'のターン');
    setText('#playerTurnLabel',(me.name||'あなた')+'のターン');
    setText('#opponentHandLabel',(op.name||'相手')+'の手札');
    setText('#opponentHandCount',(op.handCount||0)+'枚');
    setText('#opponentTerritoryLabel',(op.name||'相手')+'の縄張り');
    setText('#playerTerritoryLabel',(me.name||'あなた')+'の縄張り');
    setText('#opponentFieldTitle',(op.name||'相手')+'の場');
    setText('#playerFieldTitle',(me.name||'あなた')+'の場');
    setText('#opponentFieldCount',(op.field||[]).length+'体');
    setText('#playerFieldCount',(me.field||[]).length+'体');
    setText('#opponentTerritoryCount',String(op.territoryCount||0));
    setText('#playerTerritoryCount',String(me.territoryCount||0));
    setText('#opponentDeckCount',String(op.deckCount||0));
    setText('#playerDeckCount',String(me.deckCount||0));
    setText('#opponentDiscardCount',String((op.discard||[]).length));
    setText('#playerDiscardCount',String((me.discard||[]).length));
    setText('#activeDeckName',(s.lobby&&s.lobby.you&&s.lobby.you.deckName)||currentDeck&&currentDeck.name||'デッキ');
    setText('#activeDeckMeta',(me.name||'あなた')+' · '+myRole);
    var hand=$('#hand');
    if(hand){
      hand.innerHTML=(me.hand||[]).map(function(c){return cardMarkup(c,'hand-card')}).join('');
      $$('#hand .hand-card').forEach(function(el){el.onclick=function(){$$('#hand .hand-card').forEach(function(x){x.classList.remove('active-card')});el.classList.add('active-card');selectedCard=el.dataset.cardId;toast(el.querySelector('img').alt+' を選択しました')}})
    }
    var mf=$('.player-half .rules-field-row');
    if(mf){
      mf.innerHTML=(me.field||[]).map(function(x){return x.card?cardMarkup(x.card,'field-card'):''}).join('')+Array(Math.max(0,4-(me.field||[]).length)).fill('<div class="rules-empty"></div>').join('');
      $$('.player-half .field-card').forEach(function(el){el.onclick=function(){selectedAttacker=el.dataset.cardId;$$('.player-half .field-card').forEach(function(x){x.classList.remove('selected')});el.classList.add('selected')}})
    }
    var of=$('.opponent-half .rules-field-row');
    if(of){
      of.innerHTML=(op.field||[]).map(function(x){return x.card?cardMarkup(x.card,'field-card enemy-card'):''}).join('')+Array(Math.max(0,4-(op.field||[]).length)).fill('<div class="rules-empty"></div>').join('');
      $$('.opponent-half .field-card').forEach(function(el){el.onclick=function(){if(selectedAttacker){send('attack',{attackerId:selectedAttacker,targetId:el.dataset.cardId});selectedAttacker=null}else toast('先に自分の虫を選択してください')}})
    }
    var z=$$('.territory-cards');
    if(z[0])z[0].innerHTML=backs(op.territoryCount);
    if(z[1])z[1].innerHTML=backs(me.territoryCount);
    var f=$$('.feed-cards');
    if(f[0])f[0].innerHTML=(op.feed||[]).map(function(c){return cardMarkup(c)}).join('');
    if(f[1])f[1].innerHTML=(me.feed||[]).map(function(c){return cardMarkup(c)}).join('');
    setText('#energyText',(me.energy||0)+' コスト');
    setText('#phaseLabel',isMainPhase?'メインフェーズ':'セットフェイズ');
    refreshTurnTimer(s);
    var mainPhaseBtn=$('#mainPhaseBtn');
    if(mainPhaseBtn){mainPhaseBtn.disabled=!myTurn||s.status!=='playing'||!isSetPhase;mainPhaseBtn.title=isSetPhase?'エサを置かずにメインフェーズへ進みます':'メインフェーズ中'}
    var feed=$('#feedBtn');
    if(feed){feed.disabled=!myTurn||s.status!=='playing'||!isSetPhase;feed.title=isMainPhase?'メインフェーズではエサをセットできません':'エサをセット'}
    var endTurn=$('#endTurnBtn');if(endTurn)endTurn.disabled=!myTurn||s.status!=='playing';
    var attack=$('#attackBtn');if(attack)attack.disabled=!myTurn||s.status!=='playing'||!isMainPhase;
    var summon=$('#summonBtn');
    if(summon){summon.disabled=!myTurn||s.status!=='playing'||!isMainPhase;summon.title=isSetPhase?'先にメインフェーズへ移行してください':'場に出す'}
    if($('#battleLog'))$('#battleLog').innerHTML=(s.log||[]).map(function(x){return '<div><time>'+x.time+'</time><span>'+x.message+'</span></div>'}).join('')
  }
  function connect(){ws=new WebSocket((location.protocol==='https:'?'wss':'ws')+'://'+location.host);ws.onopen=function(){send('join',{name:($('#playerName')||{}).value||'蟲主'});toast('対戦サーバーに接続しました')};ws.onmessage=function(e){var m=JSON.parse(e.data);if(m.type==='welcome'){playerId=m.playerId;updateLobby()}else if(m.type==='state')render(m.state);else if(m.type==='match_started'){closeLobby();render(m.state)}else if(m.type==='error'){toast(m.message);if($('#lobbyHint'))$('#lobbyHint').textContent=m.message}};ws.onclose=function(){toast('サーバーとの接続が切れました')}}
  $('#mainPhaseBtn')?.addEventListener('click',function(){send('startMain')});$('#feedBtn')?.addEventListener('click',function(){selectedCard?send('setFeed',{cardId:selectedCard}):toast('手札からエサにするカードを選択してください')});$('#summonBtn')?.addEventListener('click',function(){selectedCard?send('summon',{cardId:selectedCard}):toast('手札から場に出すカードを選択してください')});$('#endTurnBtn')?.addEventListener('click',function(){send('endTurn')});$('#attackBtn')?.addEventListener('click',function(){selectedAttacker?send('attack',{attackerId:selectedAttacker}):toast('自分の虫を選択してください')});
  lobby();loadDecks();fetch('mushi_cards/cards.json').then(function(r){return r.json()}).then(function(d){catalog=d;updateLobby()}).catch(function(){toast('カードデータを読み込めません')});connect();
})();
