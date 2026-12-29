const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { createEngine } = require('./battle-engine');

const PORT = Number(process.env.PORT || 4173);
const TURN_LIMIT_MS = Number(process.env.TURN_LIMIT_MS || 120000);
const LOG_LIMIT = 300;
const ROOT = __dirname;
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.mp3':'audio/mpeg'};
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'mushi_cards', 'cards.json'), 'utf8'));
const cards = new Map(catalog.map(card => [card.card_id, card]));

function newPlayer(id, name) {
  return { id, name, deck: [], hand: [], field: [], feed: [], discard: [], territory: [], energy: 0, phase:'set', hasSetFeed:false, deckName:'', deckIds:[], ready:false };
}
function deckProblem(ids){
  if(!Array.isArray(ids) || ids.length!==20) return 'デッキは20枚必要です';
  if(ids.some(id=>typeof id!=='string' || !cards.has(id))) return 'デッキにサーバー未登録のカードがあります';
  const counts=new Map();
  for(const id of ids){ const n=(counts.get(id)||0)+1; if(n>2) return '同じカードは1デッキに2枚までです'; counts.set(id,n); }
  return null;
}
function validDeck(ids){ return deckProblem(ids)===null; }
function shuffled(ids){ const a=[...ids]; for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];} return a; }
function preparePlayer(p){ const deck=shuffled(p.deckIds); p.deck=deck; p.hand=p.deck.splice(0,4); p.field=[]; p.feed=[]; p.discard=[]; p.territory=Array.from({length:6},()=>p.deck.pop()); p.energy=0; p.phase='set'; p.hasSetFeed=false; }

const room = { roomId:'R-0917', clients: new Map(), players: [newPlayer(0,'プレイヤー A'),newPlayer(1,'プレイヤー B')], turn: 0, firstPlayer: null, turnNumber: 1, turnDeadline: 0, status:'waiting', winner:null, log:[] };
let battle=createEngine(room,cards,log);
let turnTimer=null, endingTurn=false;
let logSequence=0;
function log(message) {
  room.log.unshift({id:++logSequence,time:new Date().toLocaleTimeString('ja-JP',{hour12:false}),message});
  if(room.log.length>LOG_LIMIT) room.log.length=LOG_LIMIT;
}
function playerFor(ws) { for (const [id, client] of room.clients) if (client===ws) return id; return null; }
function stateFor(viewer) {
  const me = room.players[viewer]; const other = room.players[viewer===0?1:0];
  const lobbyPlayer=p=>({deckName:p.deckName,cardCount:p.deckIds.length,ready:p.ready});
  return {
    status:room.status, roomId:room.roomId, turn:room.turn, activePlayerId:room.turn,
    firstPlayerId:room.firstPlayer, firstPlayerName:room.players[room.firstPlayer]?.name??null,
    turnNumber:room.turnNumber, phase:room.players[room.turn].phase, serverNow:Date.now(),
    turnDeadline:room.turnDeadline, turnLimitMs:TURN_LIMIT_MS, winner:room.winner,
    lobby:{you:lobbyPlayer(me),opponent:lobbyPlayer(other)}, log:room.log,
    you:battle.view(me,true), opponent:battle.view(other,false), ...battle.pending(viewer)
  };
}
function send(ws, type, payload={}) { if (ws.readyState===1) ws.send(JSON.stringify({type,...payload})); }
function broadcast() { if(room.status!=='playing') clearTurnTimer(); for (const [id, ws] of room.clients) send(ws,'state',{state:stateFor(id)}); }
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
  p.hasSetFeed=false; p.phase='set'; p.energy=0;
  const firstTurnNoDraw = room.turnNumber===1 && playerId===room.firstPlayer;
  if(!firstTurnNoDraw){
    if(!p.deck.length){ finishByTerritory(); return; }
    battle.draw(p);
    log(`${p.name} がターン開始にドロー`);
  }
}
function advanceTurn(playerId,timedOut=false){
  if(room.status!=='playing'||room.turn!==playerId) return;
  const p=room.players[playerId];
  if(timedOut) battle.expireChoices();
  if(!endingTurn) {
    endingTurn=true;
    battle.endEffects();
  }
  if(timedOut) battle.expireChoices();
  if(battle.waiting() || room.status!=='playing') return broadcast();
  endingTurn=false;
  clearTurnTimer();
  p.energy=0;
  room.turn=1-playerId;
  room.turnNumber++;
  beginTurn(room.turn);
  if(room.status!=='playing') return;
  battle.beginTurn();
  log(timedOut?`${p.name} の時間切れ。${room.players[room.turn].name} のターン`:`${p.name} がターン終了。${room.players[room.turn].name} のターン`);
  scheduleTurnTimer();
  broadcast();
}
function startIfReady(){
  const allReady=room.players.every(p=>p.ready);
  const canStart=room.clients.size===2 && room.status==='waiting' && allReady;
  console.log(`[match] clients=${room.clients.size} ready=${room.players.map(p=>p.ready).join(',')} decks=${room.players.map(p=>p.deckIds.length).join(',')} canStart=${canStart}`);
  if(!canStart) return false;
  room.players.forEach(preparePlayer); room.status='playing'; room.firstPlayer=Math.random()<0.5?0:1; room.turn=room.firstPlayer; room.turnNumber=1;
  room.players.forEach(p=>{p.energy=0;p.phase='set';p.hasSetFeed=false;});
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
    if(seat!==null && room.status==='playing'){ clearTurnTimer(); room.winner=seat===0?1:0; room.status='finished'; log(`${room.players[seat].name} が降参`); broadcast(); }
    return;
  }
  // A triggered effect can belong to the opponent. Only the player named
  // by the current server prompt may respond, even during the other's turn.
  if(room.status==='playing' && seat!==null) {
    if(Date.now()>=room.turnDeadline) return advanceTurn(room.turn,true);
    if(msg.action==='resolveChoice' || battle.waiting() ||
        ['playCard','summon','attack','revive'].includes(msg.action)) {
      const error=battle.act(room.players[seat],msg);
      if(error) return reject(ws,error);
      if((endingTurn || battle.mustEnd()) && !battle.waiting()) return advanceTurn(room.turn);
      return broadcast();
    }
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
    battle.feed(p,p.hand.splice(idx,1)[0]);p.hasSetFeed=true;enterMainPhase(p);afterAction(`${p.name} がエサをセット`);return;
  }
  if(msg.action==='endTurn'){
    advanceTurn(id); return;
  }
  reject(ws,'不明な操作です');
}
function finishByTerritory(){clearTurnTimer();room.status='finished';const a=room.players[0].territory.length,b=room.players[1].territory.length;room.winner=a===b?null:(a>b?0:1);log(room.winner===null?'引き分け':`${room.players[room.winner].name} の勝利`);broadcast()}

const server=http.createServer((req,res)=>{let reqPath=decodeURIComponent(req.url.split('?')[0]);if(reqPath==='/')reqPath='/online.html';const file=path.normalize(path.join(ROOT,reqPath));if(!file.startsWith(ROOT)){res.writeHead(403);return res.end('Forbidden')}fs.readFile(file,(err,data)=>{if(err){res.writeHead(404);return res.end('Not found')}res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});res.end(data)})});
const wss=new WebSocketServer({server});
// Keep the result visible to the remaining player. Reuse the room once a
// new peer arrives, with fresh seats and no outstanding effects or old hands.
function resetRoom(){
  clearTurnTimer();
  endingTurn=false;
  room.players=room.players.map(({id,name})=>newPlayer(id,room.clients.has(id)?name:'プレイヤー '+(id===0?'A':'B')));
  Object.assign(room,{turn:0,firstPlayer:null,turnNumber:1,turnDeadline:0,status:'waiting',winner:null,log:[]});
  battle=createEngine(room,cards,log);
}
wss.on('connection',ws=>{
  if(room.clients.size>=2){
    send(ws,'error',{message:'このルームは満員です'});
    ws.close();
    return;
  }
  if(room.status==='finished') resetRoom();
  const id=[0,1].find(i=>!room.clients.has(i));
  room.clients.set(id,ws);
  room.players[id]=newPlayer(id,'プレイヤー '+(id===0?'A':'B'));
  send(ws,'welcome',{playerId:id,seat:id,roomId:room.roomId});
  log(room.players[id].name+' が入室');
  broadcast();
  ws.on('message',raw=>{
    try { onAction(ws,JSON.parse(raw)); }
    catch(e) { console.error('[action]',e); reject(ws,'メッセージを処理できませんでした'); }
  });
  ws.on('close',()=>{
    room.clients.delete(id);
    if(!room.clients.size) return resetRoom();
    room.players[id].ready=false;
    if(room.status==='playing'){
      room.status='finished';
      room.winner=1-id;
      log(room.players[room.winner].name+' の勝利。相手が退出しました');
    }
    broadcast();
  });
});
server.listen(PORT,()=>console.log(`蟲神器 Online server: http://localhost:${server.address().port}`));
