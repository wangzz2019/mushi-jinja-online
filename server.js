const http = require('http');
const { randomBytes } = require('node:crypto');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { createEngine } = require('./battle-engine');
const { createImageCache } = require('./card-image-cache');

const PORT = Number(process.env.PORT || 4173);
const MINUTE_MS = 60000;
const DEFAULT_TURN_MS = Number(process.env.TURN_LIMIT_MS || 2 * MINUTE_MS);
if (!Number.isSafeInteger(DEFAULT_TURN_MS) || DEFAULT_TURN_MS < 1 || DEFAULT_TURN_MS > 2147483647) {
  throw new Error('TURN_LIMIT_MS must be a positive timer duration in milliseconds');
}
const DEFAULT_MINUTES = DEFAULT_TURN_MS / MINUTE_MS;
const TURN_MINUTES = Array.from({length:10}, (_,i)=>i+1);
// Keep an explicitly configured host default, including shorter test clocks.
if (!TURN_MINUTES.includes(DEFAULT_MINUTES)) TURN_MINUTES.push(DEFAULT_MINUTES);
const RECONNECT_GRACE_MS = Number(process.env.RECONNECT_GRACE_MS || 180000);
if (!Number.isSafeInteger(RECONNECT_GRACE_MS) || RECONNECT_GRACE_MS < 1 || RECONNECT_GRACE_MS > 2147483647) {
  throw new Error('RECONNECT_GRACE_MS must be a positive timer duration in milliseconds');
}
const LOG_LIMIT = 300;
const ROOT = __dirname;
const MIME = {'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.svg':'image/svg+xml','.ico':'image/x-icon','.mp3':'audio/mpeg'};
const catalog = JSON.parse(fs.readFileSync(path.join(ROOT, 'mushi_cards', 'cards.json'), 'utf8'));
const cards = new Map(catalog.map(card => [card.card_id, card]));

function newPlayer(id, name) {
  return { id, name, deck: [], hand: [], field: [], feed: [], discard: [], territory: [], energy: 0, phase:'set', hasSetFeed:false, deckName:'', deckIds:[], ready:false, turnMinutes:DEFAULT_MINUTES };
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

const room = { roomId:'R-0917', clients: new Map(), players: [newPlayer(0,'プレイヤー A'),newPlayer(1,'プレイヤー B')], turn: 0, firstPlayer: null, turnNumber: 1, turnDeadline: 0, turnLimitMs:DEFAULT_TURN_MS, status:'waiting', winner:null, log:[] };
let battle=createEngine(room,cards,log);
let turnTimer=null, endingTurn=false;
// Seat credentials are private. Do not include them in shared snapshots or logs.
const resumeTokens = new Map();
let pause = null;
let logSequence=0;
function log(message) {
  room.log.unshift({id:++logSequence,time:new Date().toLocaleTimeString('ja-JP',{hour12:false}),message});
  if(room.log.length>LOG_LIMIT) room.log.length=LOG_LIMIT;
}
function playerFor(ws) { for (const [id, client] of room.clients) if (client===ws) return id; return null; }
function timeMismatch(){
  return room.clients.size===2 && room.players[0].turnMinutes!==room.players[1].turnMinutes;
}
function stateFor(viewer) {
  const me = room.players[viewer]; const other = room.players[viewer===0?1:0];
  const now=Date.now();
  const lobbyPlayer=p=>({deckName:p.deckName,cardCount:p.deckIds.length,ready:p.ready,
    connected:room.clients.has(p.id),turnMinutes:p.turnMinutes});
  return {
    status:room.status, roomId:room.roomId, turn:room.turn, activePlayerId:room.turn,
    firstPlayerId:room.firstPlayer, firstPlayerName:room.players[room.firstPlayer]?.name??null,
    turnNumber:room.turnNumber, phase:room.players[room.turn].phase, serverNow:now,
    paused:!!pause, reconnectDeadline:pause?.deadline ?? 0,
    turnRemainingMs:pause?.remaining ?? (room.status==='playing' ? Math.max(0,room.turnDeadline-now) : 0),
    turnDeadline:room.turnDeadline, turnLimitMs:room.turnLimitMs, winner:room.winner,
    lobby:{you:lobbyPlayer(me),opponent:lobbyPlayer(other),timeMismatch:timeMismatch(),
      turnMinuteOptions:room.status==='waiting'?TURN_MINUTES:undefined}, log:room.log,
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
function scheduleTurnTimer(duration=room.turnLimitMs){
  clearTurnTimer();
  if(room.status!=='playing') return;
  const expectedTurn=room.turn, expectedTurnNumber=room.turnNumber;
  room.turnDeadline=Date.now()+duration;
  turnTimer=setTimeout(()=>{
    if(pause||room.status!=='playing'||room.turn!==expectedTurn||room.turnNumber!==expectedTurnNumber) return;
    advanceTurn(expectedTurn,true);
  },duration);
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
  const canStart=room.clients.size===2 && room.status==='waiting' && allReady && !timeMismatch();
  console.log(`[match] clients=${room.clients.size} ready=${room.players.map(p=>p.ready).join(',')} decks=${room.players.map(p=>p.deckIds.length).join(',')} minutes=${room.players.map(p=>p.turnMinutes).join(',')} canStart=${canStart}`);
  if(!canStart) return false;
  room.turnLimitMs=Math.round(room.players[0].turnMinutes * MINUTE_MS);
  room.players.forEach(preparePlayer); room.status='playing'; room.firstPlayer=Math.random()<0.5?0:1; room.turn=room.firstPlayer; room.turnNumber=1;
  room.players.forEach(p=>{p.energy=0;p.phase='set';p.hasSetFeed=false;});
  scheduleTurnTimer();
  log(`対戦開始。${room.players[0].deckName} vs ${room.players[1].deckName}。${room.players[room.firstPlayer].name} が先攻。先攻の1ターン目はドローなし`); for(const [id,ws] of room.clients) send(ws,'match_started',{state:stateFor(id)}); broadcast();
  return true;
}
function onAction(ws,msg){
  const seat=playerFor(ws);
  if(seat===null)return;
  if(pause)return reject(ws,'再接続を待っているため、対戦を一時停止しています');
  if(msg.action==='join'){
    if(room.status!=='waiting')return;
    if(typeof msg.name==='string' && msg.name.trim()){
      room.players[seat].name=msg.name.trim().slice(0,16);
      log(`${room.players[seat].name} が入室`);
      broadcast();
    }
    return;
  }
  if(msg.action==='setTurnMinutes'){
    if(room.status!=='waiting')return reject(ws,'対戦開始後は残り時間を変更できません');
    if(!TURN_MINUTES.includes(msg.turnMinutes))return reject(ws,'残り時間を選択肢から選んでください');
    room.players[seat].turnMinutes=msg.turnMinutes;
    // Leave readiness intact so either player can resolve a mismatch.
    if(!startIfReady())broadcast();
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
    const minutes=msg.turnMinutes===undefined?room.players[seat].turnMinutes:msg.turnMinutes;
    if(!TURN_MINUTES.includes(minutes))return reject(ws,'残り時間を選択肢から選んでください');
    if(typeof msg.name==='string' && msg.name.trim()) room.players[seat].name=msg.name.trim().slice(0,16);
    if(Array.isArray(msg.cardIds)){
      const submittedProblem=deckProblem(msg.cardIds);
      if(submittedProblem){ console.log(`[deck] ${room.players[seat].name} rejected: ${submittedProblem}`); reject(ws,submittedProblem); return; }
      room.players[seat].deckIds=[...msg.cardIds]; room.players[seat].deckName=(typeof msg.deckName==='string'&&msg.deckName.trim()?msg.deckName.trim().slice(0,24):'マイデッキ');
    }
    const problem=deckProblem(room.players[seat].deckIds);
    if(problem){ console.log(`[ready] ${room.players[seat].name} rejected: ${problem}`); reject(ws,problem); return; }
    room.players[seat].turnMinutes=minutes;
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

const importImage = createImageCache(ROOT, process.env.MUSHI_IMAGE_SOURCE);
const server=http.createServer(async (req,res)=>{
  let route;
  try {
    route=decodeURIComponent(req.url.split('?')[0]);
    if(route.includes('\0')) throw new Error();
  } catch {
    res.writeHead(400);
    return res.end('Bad request');
  }
  const file=path.join(ROOT,route==='/' ? 'online.html' : route);
  if(!file.startsWith(ROOT+path.sep)){
    res.writeHead(403);
    return res.end('Forbidden');
  }
  let data;
  try {
    data=await fs.promises.readFile(file);
  } catch (err) {
    const match=/^\/mushi_cards\/images\/([A-F0-9]{32})\.png$/.exec(route);
    if(err.code==='ENOENT' && req.method==='GET' && match && cards.has(match[1])){
      data=await importImage(match[1]);
    }
    if(!data){
      res.writeHead(404);
      return res.end('Not found');
    }
  }
  res.writeHead(200,{'Content-Type':MIME[path.extname(file)]||'application/octet-stream','Cache-Control':'no-store'});
  res.end(data);
});
const wss=new WebSocketServer({server});
function clearPause(){
  if(pause)clearTimeout(pause.timer);
  pause=null;
}
function pauseMatch(id){
  // The first disconnect starts one shared grace period, even if both leave.
  if(!pause){
    const now=Date.now();
    clearTurnTimer();
    pause={
      remaining:Math.max(0,room.turnDeadline-now),
      deadline:now+RECONNECT_GRACE_MS,
      timer:setTimeout(expirePause,RECONNECT_GRACE_MS)
    };
    room.turnDeadline=0;
  }
  log(room.players[id].name+' の接続が切れました。対戦を一時停止します');
  broadcast();
}
function expirePause(){
  if(!pause)return;
  clearPause();
  if(!room.clients.size)return resetRoom();
  room.status='finished';
  room.winner=room.clients.keys().next().value;
  log('再接続の制限時間を過ぎました。'+room.players[room.winner].name+' の勝利');
  broadcast();
}
function welcome(id,ws,resumed=false){
  if(!resumed)resumeTokens.set(id,randomBytes(32).toString('hex'));
  send(ws,'welcome',{playerId:id,seat:id,roomId:room.roomId,resumeToken:resumeTokens.get(id),resumed});
}
function resetRoom(){
  clearTurnTimer();
  clearPause();
  endingTurn=false;
  room.players=room.players.map(({id,name})=>newPlayer(id,room.clients.has(id)?name:'プレイヤー '+(id===0?'A':'B')));
  Object.assign(room,{turn:0,firstPlayer:null,turnNumber:1,turnDeadline:0,turnLimitMs:DEFAULT_TURN_MS,status:'waiting',winner:null,log:[]});
  battle=createEngine(room,cards,log);
  resumeTokens.clear();
  for(const [id,ws] of room.clients)welcome(id,ws);
}
function refuse(ws,message){
  send(ws,'error',{message});
  ws.close(4003);
}
function attach(ws,id,resumed){
  // A reload may reach us before the old tab's close event. Only the
  // newest socket for a seat may submit moves or signal a disconnect.
  const previous=room.clients.get(id);
  room.clients.set(id,ws);
  if(previous)previous.close(4001);
  ws.on('message',raw=>{
    if(room.clients.get(id)!==ws)return;
    try { onAction(ws,JSON.parse(raw)); }
    catch(e) { console.error('[action]',e); reject(ws,'メッセージを処理できませんでした'); }
  });
  ws.on('close',()=>{
    if(room.clients.get(id)!==ws)return;
    room.clients.delete(id);
    if(room.status==='playing')return pauseMatch(id);
    resumeTokens.delete(id);
    if(!room.clients.size)return resetRoom();
    room.players[id].ready=false;
    broadcast();
  });
  welcome(id,ws,resumed);
  if(resumed){
    log(room.players[id].name+' が再接続しました');
    if(pause && room.clients.size===2){
      const remaining=pause.remaining;
      clearPause();
      scheduleTurnTimer(remaining);
      log('対戦を再開します');
    }
  }else{
    log(room.players[id].name+' が入室');
  }
  broadcast();
}
function resume(ws,raw){
  if(pause && Date.now()>=pause.deadline)expirePause();
  let msg;
  try { msg=JSON.parse(raw); } catch { /* Reject without exposing the seat. */ }
  if(room.status==='playing' && msg?.action==='resume'){
    for(const [id,token] of resumeTokens){
      if(token===msg.token)return attach(ws,id,true);
    }
  }
  refuse(ws,'この対戦には復帰できません。対戦が終了したか、再接続の期限が切れています。');
}
wss.on('connection',(ws,request)=>{
  ws.on('error',()=>ws.terminate());
  ws.alive=true;
  ws.on('pong',()=>{ws.alive=true;});
  if(request.url==='/resume'){
    // Never put a bearer token in the request URL. No state is sent until
    // the client has proved which of the two reserved seats it owns.
    const timeout=setTimeout(()=>ws.terminate(),8000);
    ws.once('close',()=>clearTimeout(timeout));
    ws.once('message',raw=>{clearTimeout(timeout);resume(ws,raw);});
    return;
  }
  if(room.status==='playing')return refuse(ws,'対戦中です。元のタブで対戦に戻ってください。');
  if(room.clients.size>=2)return refuse(ws,'このルームは満員です');
  if(room.status==='finished')resetRoom();
  const id=[0,1].find(i=>!room.clients.has(i));
  room.players[id]=newPlayer(id,'プレイヤー '+(id===0?'A':'B'));
  attach(ws,id,false);
});

// Also detect vanished networks where no close frame reaches the server.
const heartbeat=setInterval(()=>{
  for(const ws of room.clients.values()){
    if(ws.readyState!==1)continue;
    if(!ws.alive){ws.terminate();continue;}
    ws.alive=false;
    ws.ping();
    // Browsers handle WebSocket ping frames internally. The client also
    // needs a visible signal in case its end never receives a close event.
    send(ws,'heartbeat');
  }
},10000);
wss.on('close',()=>clearInterval(heartbeat));
server.listen(PORT,()=>console.log(`蟲神器 Online server: http://localhost:${server.address().port}`));
