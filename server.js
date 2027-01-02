const http = require('http');
const { randomBytes } = require('node:crypto');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const { createEngine } = require('./battle-engine');
const { createAiDeck, chooseAiAction } = require('./battle-ai');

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
// Pace individual moves so the other player can follow the board and log.
const AI_DELAY_MS = Number(process.env.AI_DELAY_MS || 750);
// A custom deck can recycle zero-cost cards. Limit only the AI's voluntary
// actions, never the human's turn or responses to pending effects.
const AI_MOVE_BUDGET = 60;
if (!Number.isSafeInteger(AI_DELAY_MS) || AI_DELAY_MS < 0 || AI_DELAY_MS > 2147483647) {
  throw new Error('AI_DELAY_MS must be a nonnegative timer duration in milliseconds');
}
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
function deckName(value,fallback='マイデッキ'){
  return typeof value==='string' && value.trim() ? value.trim().slice(0,24) : fallback;
}
function shuffled(ids){ const a=[...ids]; for(let i=a.length-1;i>0;i--){const j=Math.floor(Math.random()*(i+1));[a[i],a[j]]=[a[j],a[i]];} return a; }
function preparePlayer(p){ const deck=shuffled(p.deckIds); p.deck=deck; p.hand=p.deck.splice(0,4); p.field=[]; p.feed=[]; p.discard=[]; p.territory=Array.from({length:6},()=>p.deck.pop()); p.energy=0; p.phase='set'; p.hasSetFeed=false; }

const room = { roomId:'R-0917', clients: new Map(), players: [newPlayer(0,'プレイヤー A'),newPlayer(1,'プレイヤー B')], turn: 0, firstPlayer: null, turnNumber: 1, turnDeadline: 0, turnLimitMs:DEFAULT_TURN_MS, status:'waiting', winner:null, log:[] };
let battle=createEngine(room,cards,log);
let turnTimer=null, endingTurn=false;
// A computer opponent occupies a seat, never a WebSocket or a resume token.
let aiSeat=null, aiDifficulty=null, aiTimer=null, aiMovesLeft=AI_MOVE_BUDGET;
// Seat credentials are private. Do not include them in shared snapshots or logs.
const resumeTokens = new Map();
let pause = null;
let logSequence=0;
function log(message) {
  room.log.unshift({id:++logSequence,time:new Date().toLocaleTimeString('ja-JP',{hour12:false}),message});
  if(room.log.length>LOG_LIMIT) room.log.length=LOG_LIMIT;
}
function playerFor(ws) { for (const [id, client] of room.clients) if (client===ws) return id; return null; }
function connected(p){return p.id===aiSeat || room.clients.has(p.id)}
function timeMismatch(){
  return room.players.every(connected) && room.players[0].turnMinutes!==room.players[1].turnMinutes;
}
function stateFor(viewer) {
  const me = room.players[viewer]; const other = room.players[viewer===0?1:0];
  const now=Date.now();
  // Only the owner can see a human deck name. The solo player also chose the AI's deck.
  const lobbyPlayer=p=>({
    ...(p.id===viewer || p.id===aiSeat ? {deckName:p.deckName} : {}),
    cardCount:p.deckIds.length,ready:p.ready,connected:connected(p),turnMinutes:p.turnMinutes
  });
  return {
    status:room.status, roomId:room.roomId, aiSeat, aiDifficulty, turn:room.turn, activePlayerId:room.turn,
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
function broadcast() {
  if(room.status!=='playing') clearTurnTimer();
  for (const [id, ws] of room.clients) send(ws,'state',{state:stateFor(id)});
  scheduleAi();
}
function reject(ws, message) { const seat=playerFor(ws); console.warn(`[reject] seat=${seat===null?'?':seat} status=${room.status} ${message}`); send(ws,'error',{message}); }
function clearTurnTimer(){if(turnTimer){clearTimeout(turnTimer);turnTimer=null}}

// A response to a card effect takes precedence over whose turn it is.
function aiToAct(){
  if(aiSeat===null || pause || room.status!=='playing')return false;
  return battle.waiting() ? !!battle.pending(aiSeat).prompt : room.turn===aiSeat;
}
function scheduleAi(){
  clearTimeout(aiTimer);
  aiTimer=aiToAct() ? setTimeout(runAiMove,AI_DELAY_MS) : null;
}
function runAiMove(){
  aiTimer=null;
  if(!aiToAct())return;
  if(Date.now()>=room.turnDeadline)return advanceTurn(room.turn,true);
  if(!battle.waiting()) {
    if(aiMovesLeft<=0)return playMove(aiSeat,{action:'endTurn'});
    aiMovesLeft--;
  }
  // Use the same filtered view a player receives. A successful move
  // broadcasts a new board, which schedules at most one more decision.
  try {
    const state=stateFor(aiSeat);
    const excluded=new Set();
    for(let i=0;i<8;i++){
      const move=chooseAiAction(state,cards,excluded);
      const key=JSON.stringify(move);
      if(!move || excluded.has(key))break;
      const error=playMove(aiSeat,move);
      if(!error)return;
      // Some combinations of otherwise valid targets fail final validation.
      excluded.add(key);
    }
  } catch(error){
    console.error('[ai]',error);
  }
  // Never expire the human's choices or advance their turn as a fallback.
  if(!aiToAct())return;
  const {prompt}=battle.pending(aiSeat);
  if(!prompt)return playMove(aiSeat,{action:'endTurn'});
  const reply={action:'resolveChoice',promptId:prompt.id,skip:prompt.optional};
  for(const ch of prompt.choices)if(!ch.optional)reply[ch.key]=ch.options[0].value;
  const error=playMove(aiSeat,reply);
  if(error)console.warn('[ai] '+error);
}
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
  aiMovesLeft=AI_MOVE_BUDGET;
  beginTurn(room.turn);
  if(room.status!=='playing') return;
  battle.beginTurn();
  log(timedOut?`${p.name} の時間切れ。${room.players[room.turn].name} のターン`:`${p.name} がターン終了。${room.players[room.turn].name} のターン`);
  scheduleTurnTimer();
  broadcast();
}
function startIfReady(){
  const allReady=room.players.every(p=>p.ready);
  const canStart=room.players.every(connected) && room.status==='waiting' && allReady && !timeMismatch();
  console.log(`[match] clients=${room.clients.size} aiSeat=${aiSeat??'-'} ready=${room.players.map(p=>p.ready).join(',')} decks=${room.players.map(p=>p.deckIds.length).join(',')} minutes=${room.players.map(p=>p.turnMinutes).join(',')} canStart=${canStart}`);
  if(!canStart) return false;
  room.turnLimitMs=Math.round(room.players[0].turnMinutes * MINUTE_MS);
  room.players.forEach(preparePlayer); room.status='playing'; room.firstPlayer=Math.random()<0.5?0:1; room.turn=room.firstPlayer; room.turnNumber=1;
  room.players.forEach(p=>{p.energy=0;p.phase='set';p.hasSetFeed=false;});
  scheduleTurnTimer();
  log(`対戦開始。先攻は${room.players[room.firstPlayer].name}、後攻は${room.players[1-room.firstPlayer].name}。先攻の1ターン目はドローなし`);
  for(const [id,ws] of room.clients) send(ws,'match_started',{state:stateFor(id)});
  broadcast();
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
    room.players[seat].deckIds=[...msg.cardIds]; room.players[seat].deckName=deckName(msg.deckName); room.players[seat].ready=false;
    log(`${room.players[seat].name} がデッキを選択`); broadcast(); return;
  }
  if(msg.action==='ready'){
    if(room.status==='playing'){ send(ws,'match_started',{state:stateFor(seat)}); return; }
    if(room.status!=='waiting'){reject(ws,'準備完了にできるタイミングではありません');return;}
    const solo=msg.mode==='ai';
    // Check again here in case a second browser joined after the button was shown.
    if(solo && room.clients.size!==1)return reject(ws,'相手が入室したため、AI対戦は開始できません');
    const minutes=msg.turnMinutes===undefined?room.players[seat].turnMinutes:msg.turnMinutes;
    if(!TURN_MINUTES.includes(minutes))return reject(ws,'残り時間を選択肢から選んでください');
    const p=room.players[seat];
    const problem=deckProblem(msg.cardIds===undefined ? p.deckIds : msg.cardIds);
    if(problem)return reject(ws,problem);
    if(solo){
      const difficulty=msg.aiDifficulty===undefined ? 'normal' : msg.aiDifficulty;
      if(!['easy','normal','hard'].includes(difficulty))return reject(ws,'AIの難易度を選択してください');
      // Only an omitted choice requests the built-in deck. Validate both
      // players' decks before reserving a seat or changing lobby readiness.
      const custom=msg.aiDeck!==undefined;
      const ids=custom ? msg.aiDeck?.cardIds : createAiDeck(cards);
      const aiProblem=deckProblem(ids);
      if(aiProblem)return reject(ws,'AIのデッキ：'+aiProblem);
      aiSeat=1-seat;
      aiDifficulty=difficulty;
      room.players[aiSeat]={...newPlayer(aiSeat,'AI（カブト）'),ready:true,
        deckIds:[...ids],deckName:custom ? deckName(msg.aiDeck.name,'AIデッキ') : 'AI・三色デッキ',
        turnMinutes:minutes};
    }
    if(typeof msg.name==='string' && msg.name.trim())p.name=msg.name.trim().slice(0,16);
    if(msg.cardIds){
      p.deckIds=[...msg.cardIds];
      p.deckName=deckName(msg.deckName);
    }
    p.turnMinutes=minutes;
    p.ready=true;
    log(`${p.name} が準備完了`);
    if(!startIfReady())broadcast();
    return;
  }
  if(msg.action==='returnLobby'){
    if(aiSeat===null || room.status!=='finished')return reject(ws,'AI対戦の終了後に準備画面へ戻れます');
    const minutes=room.players[seat].turnMinutes;
    resetRoom();
    room.players[seat].turnMinutes=minutes;
    return broadcast();
  }
  if(msg.action==='unready'){
    if(seat!==null && room.status==='waiting'){room.players[seat].ready=false;broadcast();} return;
  }
  if(msg.action==='surrender'){
    if(seat!==null && room.status==='playing'){ clearTurnTimer(); room.winner=seat===0?1:0; room.status='finished'; log(`${room.players[seat].name} が降参`); broadcast(); }
    return;
  }
  const error=playMove(seat,msg);
  if(error)reject(ws,error);
}

// Both seats use the same validation, clock and end-of-turn effects. The
// server alone supplies the seat, regardless of the submitted message.
function playMove(seat,msg){
  if(room.status!=='playing')return 'もう1人のプレイヤーを待っています';
  if(Date.now()>=room.turnDeadline)return advanceTurn(room.turn,true);
  const p=room.players[seat];
  // A triggered effect can belong to the opponent. Only the player named
  // by the current server prompt may respond, even during the other's turn.
  if(msg.action==='resolveChoice' || battle.waiting() ||
      ['playCard','summon','attack','revive'].includes(msg.action)) {
    const error=battle.act(p,msg);
    if(error)return error;
    if(room.status==='playing' && (endingTurn || battle.mustEnd()) && !battle.waiting())return advanceTurn(room.turn);
    return broadcast();
  }
  if(room.turn!==seat)return '相手のターンです';
  if(msg.action==='draw')return 'ドローはターン開始時に自動で行われます';
  if(msg.action==='startMain'){
    if(p.phase==='main') return;
    if(p.phase!=='set')return 'メインフェイズへ移行できません';
    enterMainPhase(p); log(`${p.name} がメインフェイズへ移行`); broadcast(); return;
  }
  if(msg.action==='setFeed'){
    if(p.phase!=='set')return 'メインフェイズではエサをセットできません';
    if(p.hasSetFeed)return 'セットフェイズは1ターン1回です';
    const idx=p.hand.indexOf(msg.cardId);
    if(idx<0)return 'そのカードは手札にありません';
    battle.feed(p,p.hand.splice(idx,1)[0]);p.hasSetFeed=true;enterMainPhase(p);
    log(`${p.name} がエサをセット`);return broadcast();
  }
  if(msg.action==='endTurn')return advanceTurn(seat);
  return '不明な操作です';
}
function finishByTerritory(){clearTurnTimer();room.status='finished';const a=room.players[0].territory.length,b=room.players[1].territory.length;room.winner=a===b?null:(a>b?0:1);log(room.winner===null?'引き分け':`${room.players[room.winner].name} の勝利`);broadcast()}

// Serve only what the browser needs. Add new client files here.
const PUBLIC_FILES=new Set([
  'online.html','index.html',
  'styles.css','battle.css','deck-import.css','deck-gallery.css',
  'deck-search.js','deck-import.js','deck-import-ui.js','lobby-storage.js','deck-transfer.js',
  'deck-gallery.js','battle-audio.js','battle-log.js','online-client.js',
  'mushi_cards/cards.json','mushi_cards/deck-index.json'
]);
const PUBLIC_ASSET=/^(?:audio\/[a-z-]+\.mp3|mushi_cards\/images\/[A-F0-9]{32}\.png)$/;
const server=http.createServer((req,res)=>{
  let name;
  try { name=decodeURIComponent(req.url.split('?')[0]).slice(1)||'online.html'; }
  catch { res.writeHead(400); return res.end('Bad request'); }
  if(!PUBLIC_FILES.has(name) && !PUBLIC_ASSET.test(name)){ res.writeHead(404); return res.end('Not found'); }
  fs.readFile(path.join(ROOT,name),(err,data)=>{
    if(err){ res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200,{'Content-Type':MIME[path.extname(name)]||'application/octet-stream','Cache-Control':'no-store'});
    res.end(data);
  });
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
  clearTimeout(aiTimer);
  aiTimer=null;
  aiSeat=null;
  aiDifficulty=null;
  aiMovesLeft=AI_MOVE_BUDGET;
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
    if(pause && room.players.every(connected)){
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
