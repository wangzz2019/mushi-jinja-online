'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const WebSocket = require('ws');
const {textFile} = require('../battle-log');
const catalog = require('../mushi_cards/cards.json');
const id = name => catalog.find(c => c.name === name).card_id;
function deck(...names) {
  const ids=names.map(id);
  for(const c of catalog) {
    if(c.card_type==='虫' && c.cost===1 && !ids.includes(c.card_id)) ids.push(c.card_id);
    if(ids.length===20) break;
  }
  ids[14]=id('ラミーカミキリ');
  return ids;
}

// A deterministic shuffle only in this child process. Exercise both client
// views through the production WebSocket protocol on a fresh ephemeral port.
async function connectPlayers(t) {
  const server=spawn(process.execPath,['-e',"Math.random=()=>0.999999;require('./server')"],{
    cwd:require('node:path').join(__dirname,'..'),env:{...process.env,PORT:'0',TURN_LIMIT_MS:'120000'}
  });
  const sockets=[];
  t.after(()=>{for(const ws of sockets) ws.terminate();server.kill();});
  const [line]=await once(server.stdout,'data');
  const port=String(line).match(/localhost:(\d+)/)[1];
  async function connect() {
    const ws=new WebSocket('ws://127.0.0.1:'+port);
    sockets.push(ws);
    const messages=WebSocket.createWebSocketStream(ws,{readableObjectMode:true});
    const iter=messages[Symbol.asyncIterator]();
    const client={send:(action,v)=>ws.send(JSON.stringify({action,...v})),async next(type='state'){
      for(;;) {
        const {value,done}=await iter.next();
        assert.equal(done,false);
        const m=JSON.parse(value);
        if(m.type===type) {
          if(type==='state')client.state=m.state;
          return m;
        }
        assert.notEqual(m.type,'error',m.message);
      }
    }};
    await client.next('welcome');
    await client.next();
    return client;
  }
  const a=await connect(), b=await connect();
  await a.next(); // B joined
  async function play(who,action,values={}) {
    who.send(action,values);
    await Promise.all([a.next(),b.next()]);
    assert.equal(a.state.turnNumber,b.state.turnNumber);
    assert.equal(a.state.turn,b.state.turn);
    assert.equal(a.state.you.hand.length,b.state.opponent.handCount);
    assert.equal(b.state.you.hand.length,a.state.opponent.handCount);
    assert.equal(a.state.opponent.hand,undefined);
    assert.equal(b.state.opponent.hand,undefined);
  }
  const use=(who,name)=>{
    const c=who.state.you.hand.find(c=>c.name===name);
    assert.ok(c&&c.supported&&!c.error,name);
    const options={};
    for(const ch of c.choices) if(!ch.optional) {
      assert.equal(ch.options.length,1,ch.label);
      options[ch.key]=ch.options[0].value;
    }
    return play(who,'playCard',{cardId:c.card_id,handIndex:c.handIndex,...options});
  };
  return {a,b,play,use};
}

test('human deck names stay private in both WebSocket views and exported logs', {timeout:15000}, async t=>{
  const {a,b,play}=await connectPlayers(t);
  const cardIds=deck();
  const alice={name:'あお',deckName:'秘密の青',cardIds};
  const bob={name:'あか',deckName:'秘密の赤',cardIds};
  function check(s,own,other) {
    assert.equal(s.lobby.you.deckName,own);
    assert.ok(!JSON.stringify(s).includes(other),'opponent deck name leaked in the snapshot');
    assert.equal(s.lobby.opponent.deckName,undefined);
    assert.doesNotMatch(JSON.stringify(s.log),/秘密の/);
    if(s.status!=='waiting'){
      const {text}=textFile(s);
      assert.doesNotMatch(text,/秘密の/);
      assert.match(text,/先攻　あか\r\n後攻　あお/);
      assert.match(text,/対戦開始/);
    }
  }
  await play(a,'setDeck',{deckName:'秘密の予備',cardIds});
  check(b.state,'','秘密の予備');
  check(a.state,'秘密の予備',bob.deckName);
  await play(a,'ready',alice);
  check(a.state,alice.deckName,bob.deckName);
  check(b.state,'',alice.deckName);
  assert.equal(b.state.lobby.opponent.ready,true);
  assert.equal(b.state.lobby.opponent.cardCount,20);

  // Inspect the initial snapshot separately from the subsequent broadcast.
  b.send('ready',bob);
  for(const type of ['match_started','state']){
    const [left,right]=await Promise.all([a.next(type),b.next(type)]);
    check(left.state,alice.deckName,bob.deckName);
    check(right.state,bob.deckName,alice.deckName);
  }
  await play(b,'startMain');
  check(a.state,alice.deckName,bob.deckName);
  check(b.state,bob.deckName,alice.deckName);
  await play(a,'surrender');
  assert.equal(a.state.status,'finished');
  check(a.state,alice.deckName,bob.deckName);
  check(b.state,bob.deckName,alice.deckName);
});

test('two clients play a spell, equip, use skill 2, respond and end a turn', {timeout:15000}, async t=>{
  const {a,b,play,use}=await connectPlayers(t);
  await play(a,'ready',{name:'みどり',cardIds:deck('オカダンゴムシ','モモアカアブラムシ','蓑虫の隠れ蓑','ニホンカワトンボ')});
  await play(b,'ready',{name:'あか',cardIds:deck('ワラジムシ','キカマキリモドキ','天牛の大顎','火花の嵐','蜉蝣の閃き')});
  assert.equal(b.state.turn,1);
  assert.equal(b.state.you.hand.length,4);
  await play(b,'setFeed',{cardId:id('ワラジムシ')});
  await use(b,'キカマキリモドキ');
  await use(b,'天牛の大顎');
  await play(b,'endTurn');
  await play(a,'setFeed',{cardId:id('オカダンゴムシ')});
  await use(a,'モモアカアブラムシ');
  await use(a,'蓑虫の隠れ蓑');
  assert.equal(a.state.you.field[0].hp,900);
  await play(a,'endTurn');
  await play(b,'startMain');
  await use(b,'火花の嵐');
  assert.equal(b.state.opponent.field[0].hp,800);
  const attacker=b.state.you.field[0];
  assert.equal(attacker.skills[1].damage,700);
  assert.equal(attacker.turnAttacks,0);
  assert.equal(a.state.you.territoryDraws,0);
  await play(b,'attack',{attackerId:attacker.instanceId,skillIndex:2,targetId:b.state.opponent.field[0].instanceId});
  assert.equal(a.state.opponent.field[0].turnAttacks,1);
  assert.equal(b.state.you.field[0].turnAttacks,1);
  assert.ok(a.state.log.some(l=>/バグイーター.*1400/.test(l.message)));
  assert.equal(a.state.you.territoryCount,5);
  assert.equal(a.state.you.territoryDraws,1);
  assert.equal(b.state.opponent.territoryDraws,1);
  assert.equal(a.state.you.field.length,0);
  assert.ok(a.state.you.discard.some(c=>c.name==='蓑虫の隠れ蓑'));
  assert.match(a.state.prompt.title,/とびだす/);
  assert.equal(b.state.prompt,null);
  assert.equal(b.state.waitingForChoice,true);
  b.send('endTurn');
  assert.match((await b.next('error')).message,/選択/);
  await play(a,'resolveChoice',{promptId:a.state.prompt.id});
  assert.equal(a.state.you.territoryDraws,1);
  assert.equal(b.state.opponent.territoryDraws,1);
  assert.equal(b.state.opponent.field[0].card.name,'ラミーカミキリ');
  await use(b,'蜉蝣の閃き');
  assert.deepEqual(a.state.opponent.field.map(u=>u.turnAttacks),[1,0]);
  assert.equal(a.state.opponent.field[1].card.name,'ワラジムシ');
  await play(b,'endTurn');
  assert.equal(a.state.opponent.field.length,1);
  assert.equal(a.state.opponent.field[0].turnAttacks,0);
  assert.ok(b.state.you.discard.some(c=>c.name==='ワラジムシ'));
  assert.equal(a.state.turnNumber,4);
  const history=a.state.log;
  assert.deepEqual(history,b.state.log);
  assert.ok(history.length>8);
  assert.ok(history.some(entry=>entry.message.startsWith('対戦開始')));
  assert.ok(history.every((entry,i)=>!i || entry.id<history[i-1].id));
});

test('both clients resolve the five first-set spells through server-provided choices', {timeout:15000}, async t=>{
  const {a,b,play,use}=await connectPlayers(t);
  await play(a,'ready',{name:'あお',cardIds:deck(
    '玉響の蠢き','ワラジムシ','埋葬虫の野辺送り','蟲封じの蛍袋','天牛の大顎')});
  await play(b,'ready',{name:'あか',cardIds:deck(
    'ワラジムシ','キカマキリモドキ','天牛の大顎','モモアカアブラムシ','繚乱の足掻き','百足の狂乱')});
  await play(b,'setFeed',{cardId:id('ワラジムシ')});
  await use(b,'キカマキリモドキ');
  await use(b,'天牛の大顎');
  assert.equal(a.state.opponent.field[0].attackBonus,300);
  await play(b,'endTurn');

  await play(a,'startMain');
  await use(a,'埋葬虫の野辺送り');
  assert.equal(b.state.you.field[0].attackBonus,0);
  assert.ok(b.state.you.discard.some(c=>c.name==='天牛の大顎'));
  await use(a,'蟲封じの蛍袋');
  await use(a,'玉響の蠢き');
  assert.equal(b.state.opponent.field[0].card.name,'ワラジムシ');
  await play(a,'endTurn');
  assert.equal(b.state.opponent.field.length,0);
  assert.ok(a.state.you.discard.some(c=>c.name==='ワラジムシ'));

  await play(b,'startMain');
  const blocked=b.state.you.field[0];
  assert.equal(blocked.canAttack,false);
  b.send('attack',{attackerId:blocked.instanceId,skillIndex:1});
  assert.match((await b.next('error')).message,/攻撃できません/);
  await use(b,'繚乱の足掻き');
  assert.equal(a.state.opponent.field[0].card.name,'モモアカアブラムシ');
  assert.ok(b.state.you.hand.some(c=>c.name==='キカマキリモドキ'));
  assert.equal(b.state.you.field[0].canAttack,false);
  await play(b,'endTurn');
  await play(a,'endTurn');

  await play(b,'startMain');
  assert.equal(b.state.you.field[0].canAttack,true);
  await use(b,'百足の狂乱');
  assert.equal(a.state.opponent.field[0].skills[0].damage,400);
  await play(b,'endTurn');
  assert.equal(a.state.opponent.field[0].skills[0].damage,100);
});
