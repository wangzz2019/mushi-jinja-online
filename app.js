/* 蟲神器 Online client. The server is authoritative. */
const $ = (s, root=document) => root.querySelector(s);
const $$ = (s, root=document) => [...root.querySelectorAll(s)];

const client = {
  socket: null,
  playerId: null,
  roomId: null,
  state: null,
  selectedCardId: null,
  selectedTargetId: null,
  serverUrl: new URLSearchParams(location.search).get('server') ||
    ((location.protocol === 'http:' || location.protocol === 'https:')
      ? `ws://${location.host || 'localhost:4173'}`
      : 'ws://localhost:4173'),
  reconnectTimer: null,
  retry: 0
};

function toast(message, sticky=false){
  const t=$('#toast'); if(!t) return;
  t.textContent=message; t.classList.add('show');
  clearTimeout(window.toastTimer);
  if(!sticky) window.toastTimer=setTimeout(()=>t.classList.remove('show'),2600);
}
function now(){return new Date().toLocaleTimeString('ja-JP',{hour12:false});}
function log(message){
  const el=$('#battleLog'); if(!el) return;
  el.insertAdjacentHTML('afterbegin',`<div><time>${now()}</time><span>${message}</span></div>`);
  while(el.children.length>5) el.lastElementChild.remove();
}
function setConnection(text, good=false){
  let badge=$('#connectionBadge');
  if(!badge){
    const meta=$('.room-meta');
    if(meta){meta.innerHTML='<span class="live-dot"></span><span id="connectionBadge"></span><span class="divider"></span><span id="roomLabel">ルーム未接続</span>'; badge=$('#connectionBadge');}
  }
  if(badge){badge.textContent=text; badge.previousElementSibling.className=good?'live-dot':'offline-dot';}
}
function ensureOverlay(){
  if($('#matchOverlay')) return;
  document.body.insertAdjacentHTML('beforeend',`<div class="match-overlay" id="matchOverlay"><div class="match-dialog"><div class="brand-mark">蟲</div><span class="eyebrow">ONLINE MATCH</span><h2 id="matchTitle">サーバーに接続中</h2><p id="matchMessage">対戦サーバーを探しています…</p><label>プレイヤー名<input id="playerName" maxlength="16" value="蟲主"></label><button class="primary-btn" id="joinButton">接続する</button><small>サーバー: <code id="serverLabel"></code></small></div></div>`);
  $('#serverLabel').textContent=client.serverUrl;
  $('#joinButton').addEventListener('click',()=>connect(true));
}
function hideOverlay(){const o=$('#matchOverlay'); if(o)o.classList.add('hidden');}
function showOverlay(title,msg,allow=true){ensureOverlay();$('#matchTitle').textContent=title;$('#matchMessage').textContent=msg;$('#joinButton').disabled=!allow;$('#matchOverlay').classList.remove('hidden');}
function send(action, payload={}){
  if(!client.socket || client.socket.readyState!==WebSocket.OPEN){toast('サーバーに接続されていません');return false;}
  client.socket.send(JSON.stringify({action,...payload})); return true;
}
function connect(manual=false){
  ensureOverlay();
  if(client.socket && [WebSocket.OPEN,WebSocket.CONNECTING].includes(client.socket.readyState)) return;
  if(manual){client.retry=0; client.serverUrl=$('#serverLabel').textContent || client.serverUrl;}
  showOverlay('サーバーに接続中','対戦サーバーを探しています…',false);
  setConnection('接続中',false);
  try{client.socket=new WebSocket(client.serverUrl)}catch(e){showOverlay('接続できません',`WebSocket URLを確認してください: ${client.serverUrl}`,true);return;}
  client.socket.addEventListener('open',()=>{
    client.retry=0; setConnection('接続済み',true);
    send('join',{name:$('#playerName')?.value?.trim()||'蟲主'});
  });
  client.socket.addEventListener('message',event=>{let msg;try{msg=JSON.parse(event.data)}catch{return}handleMessage(msg)});
  client.socket.addEventListener('close',()=>{
    setConnection('切断',false); showOverlay('サーバーから切断されました','サーバーを起動してから再接続してください。',true);
    if(client.retry<3){client.retry++;clearTimeout(client.reconnectTimer);client.reconnectTimer=setTimeout(()=>connect(false),1500*client.retry)}
  });
  client.socket.addEventListener('error',()=>{setConnection('接続エラー',false);showOverlay('接続できません',`サーバーが起動しているか確認してください。\n${client.serverUrl}`,true)});
}
function handleMessage(msg){
  switch(msg.type){
    case 'welcome': client.playerId=msg.playerId;client.roomId=msg.roomId;$('#roomLabel').textContent=`対戦ルーム ${msg.roomId}`;break;
    case 'waiting': showOverlay('対戦相手を待機中',`${msg.count||1}/2 人が接続しています。もう一人の参加を待っています…`,false); break;
    case 'match_started': hideOverlay(); toast('対戦が始まりました'); if(msg.state) renderState(msg.state); break;
    case 'state': hideOverlay(); renderState(msg.state||msg); break;
    case 'log': log(msg.message||''); break;
    case 'error': toast(msg.message||'操作できません'); break;
    case 'match_ended': renderState(msg.state||client.state||{}); toast(msg.message||'対戦終了'); showOverlay('対戦終了',msg.message||'対戦が終了しました。',true); break;
    default: if(msg.state) renderState(msg.state);
  }
}
function cardImage(card){return card?.image || card?.image_path || card?.image_url || `mushi_cards/images/${card.id||card.card_id}.png`;}
function normalizeCard(item){ return item?.card ? {...item.card, id:item.card.card_id||item.card.id, hp:item.hp ?? item.card.hp} : {...item, id:item?.card_id||item?.id}; }
function cardMarkup(rawCard, cls=''){
  const card=normalizeCard(rawCard); const id=card.id||''; const name=card.name||'虫カード';
  const hp=card.hp ?? card.health ?? ''; const atk=card.attack ?? card.skill1_damage ?? '';
  return `<div class="insect-card ${cls}" data-card-id="${id}"><div class="card-art"><img src="${cardImage(card)}" alt="${name}" onerror="this.style.visibility='hidden'"></div><div class="card-tag">${card.family||card.type||'虫'} · ${card.color||''}</div><h3>${name}</h3><div class="stats"><b>ATK ${atk}</b><b>HP ${hp}</b></div></div>`;
}
function renderCards(selector,cards=[],cls=''){
  const el=$(selector);if(!el)return;
  el.innerHTML=cards.map(c=>cardMarkup(c,cls)).join('');
}
function renderField(selector,cards=[]){
  const el=$(selector);if(!el)return;
  const html=cards.map(c=>cardMarkup(c,'field-card')).join('');
  el.innerHTML=html + Array.from({length:Math.max(0,4-cards.length)},()=>'<div class="rules-empty"></div>').join('');
}
function renderState(s){
  client.state=s||{};
  const me=s.you||s.me||{}; const opp=s.opponent||s.enemy||{};
  const myTurn=(s.turn===client.playerId) || s.isMyTurn===true;
  const turn=s.turnNumber??s.turnNo??1;
  const turnEl=$('#turnNo');if(turnEl)turnEl.textContent=String(turn).padStart(2,'0');
  const energyEl=$('#energyText');if(energyEl)energyEl.textContent=`${me.energy??me.cost??0} コスト`;
  const life=opp.life ?? opp.territoryCount ?? 6; const lifeText=$('#enemyLifeText');if(lifeText)lifeText.textContent=`${life} / 6`;
  const lifeBar=$('#enemyLifeBar');if(lifeBar)lifeBar.style.width=`${Math.max(0,Math.min(100,life/6*100))}%`;
  const owner=$('.turn-owner strong');if(owner)owner.textContent=myTurn?'あなたのターン':'相手のターン';
  const timer=$('#timer');if(timer&&s.turnTimeLeft!=null)timer.textContent=`00:${String(s.turnTimeLeft).padStart(2,'0')}`;
  const phase=$('.rules-divider b');if(phase)phase.textContent=`第 ${String(turn).padStart(2,'0')} ターン`;
  renderField('.player-half .rules-field-row',me.field||[]);
  renderField('.opponent-half .rules-field-row',opp.field||[]);
  renderCards('#hand',me.hand||[],'hand-card');
  $$('.territory-cards').forEach((zone,i)=>{const n=(i===0?opp:me).territoryCount ?? ((i===0?opp:me).territory||[]).length ?? 0;zone.innerHTML=Array.from({length:Math.max(0,Math.min(6,n))},()=>'<div class="territory-back"></div>').join('')});
  $$('.rules-feed .feed-cards').forEach((zone,i)=>{const source=i===0?opp:me;const n=source.feedCount??(source.feed||[]).length??0;zone.innerHTML=Array.from({length:n},()=>'<div class="territory-back mini"></div>').join('')});
  const attack=$('#attackBtn'), draw=$('#drawBtn'), end=$('#endTurnBtn');
  [attack,draw,end].forEach(b=>{if(b)b.disabled=!myTurn});
  if(Array.isArray(s.log)){ const el=$('#battleLog'); if(el){el.innerHTML=s.log.map(x=>`<div><time>${x.time||''}</time><span>${x.message||''}</span></div>`).join('')}}
  if(s.status==='waiting'){showOverlay('対戦相手を待機中','もう一人の参加を待っています…',false)} else if(s.status==='playing'){hideOverlay()}
  if(s.winner!=null){toast(s.winner===client.playerId?'勝利しました':'敗北しました');showOverlay('対戦終了',s.winner===client.playerId?'あなたの勝利です':'相手の勝利です',true)}
}
function selectedFieldId(){return $('.player-half .rules-field-row .insect-card.selected,[data-card-id].selected')?.dataset.cardId || client.selectedCardId;}

document.addEventListener('click',e=>{
  const hand=e.target.closest('#hand .hand-card');
  if(hand){$$('#hand .hand-card').forEach(c=>c.classList.remove('active-card'));hand.classList.add('active-card');client.selectedCardId=hand.dataset.cardId;toast(`${hand.querySelector('h3')?.textContent||'カード'} を選択しました`);return}
  const field=e.target.closest('.player-half .insect-card');
  if(field){$$('.player-half .insect-card').forEach(c=>c.classList.remove('selected'));field.classList.add('selected');client.selectedCardId=field.dataset.cardId;toast('場の虫を選択中');return}
  const target=e.target.closest('.opponent-half .insect-card');
  if(target){$$('.opponent-half .insect-card').forEach(c=>c.classList.remove('targeted'));target.classList.add('targeted');client.selectedTargetId=target.dataset.cardId;toast('攻撃対象を選択中')}
});
$('#attackBtn')?.addEventListener('click',()=>send('attack',{attackerId:selectedFieldId(),targetId:client.selectedTargetId}));
$('#drawBtn')?.addEventListener('click',()=>send('draw'));
$('#feedBtn')?.addEventListener('click',()=>send('setFeed',{cardId:client.selectedCardId}));
$('#summonBtn')?.addEventListener('click',()=>send('summon',{cardId:client.selectedCardId}));
$('#endTurnBtn')?.addEventListener('click',()=>send('endTurn'));
$('#soundBtn')?.addEventListener('click',e=>{e.currentTarget.textContent=e.currentTarget.textContent==='♫'?'×':'♫'});
$('#quitBtn')?.addEventListener('click',()=>$('#quitModal')?.classList.add('show'));
$('#cancelQuit')?.addEventListener('click',()=>$('#quitModal')?.classList.remove('show'));
$('#confirmQuit')?.addEventListener('click',()=>{if(client.socket)client.socket.close();$('#quitModal')?.classList.remove('show');toast('対戦ルームから退出しました')});
document.addEventListener('keydown',e=>{if(e.key.toLowerCase()==='a')$('#attackBtn')?.click();if(e.key.toLowerCase()==='e')$('#feedBtn')?.click();if(e.key.toLowerCase()==='s')$('#summonBtn')?.click();if(e.key==='Enter')$('#endTurnBtn')?.click()});
ensureOverlay(); setTimeout(()=>connect(false),120);
