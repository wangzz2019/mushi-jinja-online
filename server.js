const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = Number(process.env.PORT || 4173);
const TURN_LIMIT_MS = Number(process.env.TURN_LIMIT_MS || 120000);
const ROOT = __dirname;
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon'};
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'mushi_cards', 'cards.json'), 'utf8'));
const cards = new Map(catalog.map(card => [card.card_id, card]));

function publicCard(id) {
  const c = cards.get(id);
  return c ? { card_id:c.card_id, name:c.name, cost:c.cost || 0, hp:c.hp || 0, skill1_name:c.skill1_name, skill1_damage:c.skill1_damage || 0, skill1_text:c.skill1_text, skill2_name:c.skill2_name, skill2_damage:c.skill2_damage || 0, skill2_text:c.skill2_text, card_type:c.card_type, color:c.color, image_path:`mushi_cards/images/${c.card_id}.png` } : null;
}
function pickDeck() {
  const preferred = ['1085691B88304BB28C1533E71E77BFB0','E7640A553BD241D0B6FC17A89FEEFD6E','1FF0E821E7FA47258266C12F34244BED','9D5DC469186F4FB2A5FAA9EC54E14BFB','E18451FD7E504C9AB7F21DD2792297E5','C814CB3D9C25433DBA09FD1760B89B39'];
  const all = catalog.filter(c => c.card_type === '虫').map(c => c.card_id);
  const low = catalog.filter(c => c.card_type === '虫' && (c.cost || 0) <= 2).sort((a,b)=>(a.cost||0)-(b.cost||0)).map(c=>c.card_id).filter(id=>!preferred.includes(id));
  const deck = [...low.slice(0,4), ...preferred, ...all.filter(id => !preferred.includes(id) && !low.includes(id))];
  return deck.slice(0, 20);
}
function newPlayer(id, name) {
  return { id, name, deck: [], hand: [], field: [], feed: [], discard: [], territory: [], energy: 0, phase:'set', hasSetFeed:false, attacked: [], deckName:'', deckIds:[], ready:false };
}
function deckProblem(ids){
  if(!Array.isArray(ids) || ids.length!==20) return 'デッキは20枚必要です';
  const unknown=ids.find(id=>typeof id!=='string' || !cards.has(id));
  if(unknown) return 'デッキにサーバー未登録のカードがあります: '+unknown;
  const counts=new Map();
  for(const id of ids){ const n=(counts.get(id)||0)+1; if(n>2) return '同じカードは1デッキに2枚までです'; counts.set(id,n); }
  return null;
}
function validDeck(ids){ return deckProblem(ids)===null; }
function shuffled(ids){ const a=[...ids]; for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];} return a; }
const COLOR_ADVANTAGE = {赤:'緑',緑:'青',青:'赤'};
function preparePlayer(p){ const deck=shuffled(p.deckIds); p.deck=deck; p.hand=p.deck.splice(0,4); p.field=[]; p.feed=[]; p.discard=[]; p.territory=Array.from({length:6},()=>p.deck.pop()); p.energy=0; p.phase='set'; p.hasSetFeed=false; p.attacked=[]; }

const room = { roomId:'R-0917', clients: new Map(), players: [newPlayer(0,'プレイヤー A'),newPlayer(1,'プレイヤー B')], turn: 0, firstPlayer: null, turnNumber: 1, turnDeadline: 0, status:'waiting', winner:null, log:[] };
let turnTimer=null;
function log(message) { room.log.unshift({time:new Date().toLocaleTimeString('ja-JP',{hour12:false}),message}); room.log=room.log.slice(0,8); }
function playerFor(ws) { for (const [id, client] of room.clients) if (client===ws) return id; return null; }
function stateFor(viewer) {
  const me = room.players[viewer]; const other = room.players[viewer===0?1:0];
  return { status:room.status, roomId:room.roomId, turn:room.turn, activePlayerId:room.turn, firstPlayerId:room.firstPlayer, firstPlayerName:room.firstPlayer===null?null:room.players[room.firstPlayer].name, turnNumber:room.turnNumber, turnDeadline:room.turnDeadline, winner:room.winner, lobby:{you:{deckName:me.deckName,cardCount:me.deckIds.length,ready:me.ready},opponent:{deckName:other.deckName,cardCount:other.deckIds.length,ready:other.ready}}, you: {id:me.id,name:me.name,hand:me.hand.map(publicCard),field:me.field.map(x=>({...x,card:publicCard(x.card_id)})),feed:me.feed.map(publicCard),discard:me.discard.map(publicCard),territoryCount:me.territory.length,deckCount:me.deck.length,energy:me.energy,phase:me.phase,hasSetFeed:me.hasSetFeed}, opponent:{id:other.id,name:other.name,handCount:other.hand.length,field:other.field.map(x=>({...x,card:publicCard(x.card_id)})),feed:other.feed.map(publicCard),discard:other.discard.map(publicCard),territoryCount:other.territory.length,deckCount:other.deck.length}, log:room.log };
}
function send(ws, type, payload={}) { if (ws.readyState===1) ws.send(JSON.stringify({type,...payload})); }
function broadcast() { for (const [id, ws] of room.clients) send(ws,'state',{state:stateFor(id)}); }
function reject(ws, message) { const seat=playerFor(ws); console.warn(`[reject] seat=${seat===null?'?':seat} status=${room.status} ${message}`); send(ws,'error',{message}); }
function current(ws) { const id=playerFor(ws); if (id===null) return null; if (room.status!=='playing') { reject(ws,'もう1人のプレイヤーを待っています'); return null; } if(room.turn!==id){reject(ws,'相手のターンです');return null;} return room.players[id]; }
function cardIn(hand,id){return hand.findIndex(x=>x===id)}
function afterAction(message){log(message);broadcast()}
function clearTurnTimer(){if(turnTimer){clearTimeout(turnTimer);turnTimer=null}}
function scheduleTurnTimer(){
  clearTurnTimer();
  if(room.status!=='playing') return;
  const expectedTurn=room.turn, expectedTurnNumber=room.turnNumber;
  room.turnDeadline=Date.now()+TURN_LIMIT_MS;
  turnTimer=setTimeout(()=>{
    if(room.status!=='playing'||room.turn!==expectedTurn||room.turnNumber!==expectedTurnNumber) return;
    advanceTurn(expectedTurn,true);
  },TURN_LIMIT_MS);
}
function enterMainPhase(p){p.phase='main';p.energy=p.feed.length}
function beginTurn(playerId){
  const p=room.players[playerId];
  p.hasSetFeed=false; p.attacked=[]; p.phase='set'; p.energy=0;
  const firstTurnNoDraw = room.turnNumber===1 && playerId===room.firstPlayer;
  if(!firstTurnNoDraw){
    if(!p.deck.length){ finishByTerritory(); return; }
    p.hand.push(p.deck.shift());
    log(`${p.name} がターン開始にドロー`);
  }
}
function advanceTurn(playerId,timedOut=false){
  if(room.status!=='playing'||room.turn!==playerId) return false;
  const p=room.players[playerId];
  clearTurnTimer();
  room.turn=playerId===0?1:0; room.turnNumber++; beginTurn(room.turn);
  if(room.status==='finished'){broadcast();return true;}
  log(timedOut?`${p.name} の時間切れ。${room.players[room.turn].name} のターン`:`${p.name} がターン終了。${room.players[room.turn].name} のターン`);
  scheduleTurnTimer(); broadcast(); return true;
}
function startIfReady(){
  const allReady=room.players.every(p=>p.ready);
  const canStart=room.clients.size===2 && room.status==='waiting' && allReady;
  console.log(`[match] clients=${room.clients.size} ready=${room.players.map(p=>p.ready).join(',')} decks=${room.players.map(p=>p.deckIds.length).join(',')} canStart=${canStart}`);
  if(!canStart) return false;
  room.players.forEach(preparePlayer); room.status='playing'; room.firstPlayer=Math.random()<0.5?0:1; room.turn=room.firstPlayer; room.turnNumber=1;
  room.players.forEach(p=>{p.energy=0;p.phase='set';p.hasSetFeed=false;p.attacked=[]});
  scheduleTurnTimer();
  log(`対戦開始。${room.players[0].deckName} vs ${room.players[1].deckName}。${room.players[room.firstPlayer].name} が先攻。先攻の1ターン目はドローなし`); for(const [id,ws] of room.clients) send(ws,'match_started',{state:stateFor(id)}); broadcast();
  return true;
}
function onAction(ws,msg){
  const seat=playerFor(ws);
  if(msg.action==='join'){
    if(seat!==null && typeof msg.name==='string' && msg.name.trim()){
      room.players[seat].name=msg.name.trim().slice(0,16);
      log(`${room.players[seat].name} が入室`);
      broadcast();
    }
    return;
  }
  if(msg.action==='setDeck'){
    if(seat===null || room.status!=='waiting'){reject(ws,'デッキを変更できるタイミングではありません');return;}
    if(!validDeck(msg.cardIds)){reject(ws,'デッキは有効なカード20枚で、同じカードは2枚までです');return;}
    room.players[seat].deckIds=[...msg.cardIds]; room.players[seat].deckName=(typeof msg.deckName==='string'&&msg.deckName.trim()?msg.deckName.trim().slice(0,24):'マイデッキ'); room.players[seat].ready=false;
    log(`${room.players[seat].name} が「${room.players[seat].deckName}」を選択`); broadcast(); return;
  }
  if(msg.action==='ready'){
    if(seat===null){reject(ws,'準備完了にできるタイミングではありません');return;}
    if(room.status==='playing'){ send(ws,'match_started',{state:stateFor(seat)}); return; }
    if(room.status!=='waiting'){reject(ws,'準備完了にできるタイミングではありません');return;}
    if(typeof msg.name==='string' && msg.name.trim()) room.players[seat].name=msg.name.trim().slice(0,16);
    if(Array.isArray(msg.cardIds)){
      const submittedProblem=deckProblem(msg.cardIds);
      if(submittedProblem){ console.log(`[deck] ${room.players[seat].name} rejected: ${submittedProblem}`); reject(ws,submittedProblem); return; }
      room.players[seat].deckIds=[...msg.cardIds]; room.players[seat].deckName=(typeof msg.deckName==='string'&&msg.deckName.trim()?msg.deckName.trim().slice(0,24):'マイデッキ');
    }
    const problem=deckProblem(room.players[seat].deckIds);
    if(problem){ console.log(`[ready] ${room.players[seat].name} rejected: ${problem}`); reject(ws,problem); return; }
    room.players[seat].ready=true; log(`${room.players[seat].name} が準備完了`); if(!startIfReady()) broadcast(); return;
  }
  if(msg.action==='unready'){
    if(seat!==null && room.status==='waiting'){room.players[seat].ready=false;broadcast();} return;
  }
  if(msg.action==='surrender'){
    if(seat!==null){ clearTurnTimer(); room.winner=seat===0?1:0; room.status='finished'; log(`${room.players[seat].name} が降参`); broadcast(); }
    return;
  }
  const p=current(ws); if(!p) return; const id=p.id;
  if(msg.action==='draw'){ reject(ws,'ドローはターン開始時に自動で行われます'); return; }
  if(msg.action==='startMain'){
    if(p.phase==='main') return;
    if(p.phase!=='set'){reject(ws,'メインフェイズへ移行できません');return}
    enterMainPhase(p); log(`${p.name} がメインフェイズへ移行`); broadcast(); return;
  }
  if(msg.action==='setFeed'){
    if(p.phase!=='set'){reject(ws,'メインフェイズではエサをセットできません');return}
    if(p.hasSetFeed){reject(ws,'セットフェイズは1ターン1回です');return}
    const idx=cardIn(p.hand,msg.cardId); if(idx<0){reject(ws,'そのカードは手札にありません');return}
    p.feed.push(p.hand.splice(idx,1)[0]);p.hasSetFeed=true;enterMainPhase(p);afterAction(`${p.name} がエサをセット`);return;
  }
  if(msg.action==='summon'){
    if(p.phase!=='main'){reject(ws,'セットフェイズを終えてメインフェイズへ移行してください');return}
    const idx=cardIn(p.hand,msg.cardId);const c=cards.get(msg.cardId);if(idx<0||!c||c.card_type!=='虫'){reject(ws,'召喚できる虫カードではありません');return}if((c.cost||0)>p.energy){reject(ws,'コストが足りません');return}
    p.hand.splice(idx,1);p.energy-=c.cost||0;p.field.push({card_id:msg.cardId,hp:c.hp||0,maxHp:c.hp||0});afterAction(`${p.name} が ${c.name} を場に出した`);return;
  }
  if(msg.action==='attack'){
    if(p.phase!=='main'){reject(ws,'セットフェイズを終えてメインフェイズへ移行してください');return}
    const attacker=p.field.find(x=>x.card_id===msg.attackerId);const opponent=room.players[id===0?1:0];if(!attacker){reject(ws,'攻撃する虫を選んでください');return}if(p.attacked.includes(msg.attackerId)){reject(ws,'この虫は今ターン攻撃済みです');return}
    const c=cards.get(msg.attackerId);const baseDamage=Number(c?.skill1_damage)||100;if(opponent.field.length && !msg.targetId){reject(ws,'相手の場から攻撃対象を選んでください');return}p.attacked.push(msg.attackerId);const target=opponent.field.find(x=>x.card_id===msg.targetId);
    if(target){const tc=cards.get(target.card_id);const isAdvantage=Boolean(c?.color&&tc?.color&&COLOR_ADVANTAGE[c.color]===tc.color);const damage=isAdvantage?baseDamage*2:baseDamage;target.hp-=damage;if(target.hp<=0){opponent.field=opponent.field.filter(x=>x!==target);opponent.discard.push(target.card_id);takeTerritory(opponent);}afterAction(`${p.name} の ${c?.name||'虫'} が ${tc?.name||'虫'} に ${damage} ダメージ${isAdvantage?'（弱点 x2）':''}`)}
    else {takeTerritory(opponent);afterAction(`${p.name} が直接攻撃。${opponent.name} の縄張りが減少`)}
    return;
  }
  if(msg.action==='endTurn'){
    advanceTurn(id); return;
  }
  reject(ws,'不明な操作です');
}
function takeTerritory(p){ if(p.territory.length){const card=p.territory.pop();p.hand.push(card)} else {clearTurnTimer();room.winner=room.players.find(x=>x!==p).id;room.status='finished';log(`${room.players.find(x=>x!==p).name} の勝利`)} }
function finishByTerritory(){clearTurnTimer();room.status='finished';const a=room.players[0].territory.length,b=room.players[1].territory.length;room.winner=a===b?null:(a>b?0:1);log(room.winner===null?'引き分け':`${room.players[room.winner].name} の勝利`);broadcast()}

const server=http.createServer((req,res)=>{let reqPath=decodeURIComponent(req.url.split('?')[0]);if(reqPath==='/')reqPath='/online.html';const file=path.normalize(path.join(ROOT,reqPath));if(!file.startsWith(ROOT)){res.writeHead(403);return res.end('Forbidden')}fs.readFile(file,(err,data)=>{if(err){res.writeHead(404);return res.end('Not found')}res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});res.end(data)})});
const wss=new WebSocketServer({server});
wss.on('connection',ws=>{if(room.clients.size>=2){send(ws,'error',{message:'このルームは満員です'});ws.close();return}const id=[0,1].find(i=>!room.clients.has(i));room.clients.set(id,ws);room.players[id].name=`プレイヤー ${id===0?'A':'B'}`;send(ws,'welcome',{playerId:id,seat:id,roomId:room.roomId});log(`${room.players[id].name} が入室`);broadcast();startIfReady();ws.on('message',raw=>{try{onAction(ws,JSON.parse(raw))}catch(e){reject(ws,'メッセージを処理できませんでした')}});ws.on('close',()=>{room.clients.delete(id);room.players[id].ready=false;if(room.status==='playing'){clearTurnTimer();room.status='finished';room.winner=id===0?1:0;log(`${room.players[id===0?1:0].name} の勝利。相手が退出しました`)}broadcast()})});
server.listen(PORT,()=>console.log(`蟲神器 Online server: http://localhost:${PORT}`));
