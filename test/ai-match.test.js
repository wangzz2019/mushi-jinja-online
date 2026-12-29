'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const catalog = require('../mushi_cards/cards.json');

// Preserve deck order and give seat 1 the first turn. The first
// territory card is a human reaction that must interrupt the AI's turn.
const cardIds = catalog.filter(c => c.card_type === '虫' && c.cost === 1 &&
  !c.skill2_name && !c.skill1_text).slice(0, 10).map(c => c.card_id);
cardIds.push(...cardIds);
cardIds[14] = catalog.find(c => c.name === 'ラミーカミキリ').card_id;
const solo = {mode:'ai', name:'こども', deckName:'練習用', cardIds, turnMinutes:3};

async function room(t, aiDelay = 20) {
  const server = spawn(process.execPath, ['-e', "Math.random=()=>0.999999;require('./server')"], {
    cwd: require('node:path').join(__dirname, '..'),
    env: {...process.env, PORT:'0', TURN_LIMIT_MS:'120000', RECONNECT_GRACE_MS:'10000', AI_DELAY_MS:String(aiDelay)}
  });
  const sockets = [];
  t.after(() => { for (const ws of sockets) ws.terminate(); server.kill(); });
  const [line] = await once(server.stdout, 'data');
  const url = 'ws://127.0.0.1:' + String(line).match(/localhost:(\d+)/)[1];
  return async function connect(token, denied = false) {
    const ws = new WebSocket(url + (token ? '/resume' : '/'));
    sockets.push(ws);
    const messages = WebSocket.createWebSocketStream(ws, {readableObjectMode:true})[Symbol.asyncIterator]();
    const send = (action, data) => ws.send(JSON.stringify({action, ...data}));
    if (token) ws.once('open', () => send('resume', {token}));
    async function next(type = 'state') {
      for (;;) {
        const {value, done} = await messages.next();
        assert.equal(done, false, 'socket closed while waiting for ' + type);
        const m = JSON.parse(value);
        if (m.type === 'heartbeat') continue;
        assert.equal(m.type, type, m.message);
        if (!m.state) return m;
        assert.equal(m.state.opponent.hand, undefined);
        assert.equal(m.state.opponent.deck, undefined);
        return m.state;
      }
    }
    if (denied) {
      await next('error');
      assert.equal((await messages.next()).done, true);
      return;
    }
    const welcome = await next('welcome');
    const initial = await next();
    return {ws, send, next, welcome, initial};
  };
}

test('disconnecting during AI thinking pauses moves and resuming restarts them', {timeout:10000}, async t => {
  const connect = await room(t, 500);
  const a = await connect();
  a.send('ready', solo);
  await a.next('match_started');
  const initial = await a.next();
  assert.equal(initial.turn, initial.aiSeat);
  const closed = once(a.ws, 'close');
  a.ws.close();
  await closed;
  await delay(700); // Longer than the pending AI action.
  const back = await connect(a.welcome.resumeToken);
  assert.deepEqual(back.initial.opponent, initial.opponent);
  assert.equal(back.initial.paused, false);
  assert.ok(back.initial.turnRemainingMs > initial.turnRemainingMs - 500);
  const fed = await back.next();
  assert.equal(fed.opponent.feed.length, 1);
  assert.equal(fed.phase, 'main');
  back.send('surrender');
  assert.equal((await back.next()).status, 'finished');
  back.send('returnLobby');
  await back.next('welcome');
  assert.equal((await back.next()).status, 'waiting');
  await delay(600);
  back.send('setTurnMinutes', {turnMinutes:5});
  const stillWaiting = await back.next();
  assert.equal(stillWaiting.status, 'waiting');
  assert.equal(stillWaiting.lobby.you.turnMinutes, 5);
});

test('a solo player can switch from waiting, resume a reaction and finish a full AI battle', {timeout:15000}, async t => {
  const connect = await room(t);
  const a = await connect();
  for (const invalid of [{cardIds:cardIds.slice(1)}, {cardIds:Array(20).fill(cardIds[0])}, {turnMinutes:11}]) {
    a.send('ready', {...solo, ...invalid});
    await a.next('error');
  }
  a.send('ready', {cardIds});
  const lobby = await a.next();
  assert.equal(lobby.status, 'waiting');
  assert.equal(lobby.lobby.opponent.connected, false);
  a.send('ready', solo);
  const start = await a.next('match_started');
  assert.equal(start.aiSeat, 1);
  assert.equal(start.turn, start.aiSeat);
  assert.equal(start.turnLimitMs, 180000);
  assert.equal(start.lobby.opponent.turnMinutes, 3);
  assert.equal(start.lobby.opponent.connected, true);
  assert.equal(start.lobby.opponent.cardCount, 20);
  assert.equal(start.you.name, solo.name);
  assert.match(start.opponent.name, /AI/);
  assert.equal(start.opponent.handCount, 4);
  let s = await a.next();
  while (!s.prompt) {
    assert.equal(s.turnNumber, 1);
    s = await a.next();
  }
  assert.match(s.prompt.title, /とびだす/);
  assert.equal(s.opponent.feed.length, 1);
  assert.equal(s.opponent.field[0].turnAttacks, 1);
  assert.equal(s.you.territoryDraws, 1);
  const closed = once(a.ws, 'close');
  a.ws.close();
  await closed;
  await connect(undefined, true);
  await connect('invalid-token', true);
  const back = await connect(a.welcome.resumeToken);
  assert.equal(back.welcome.resumed, true);
  assert.equal(back.initial.paused, false);
  assert.equal(back.initial.aiSeat, 1);
  assert.deepEqual(back.initial.prompt, s.prompt);
  assert.deepEqual(back.initial.you, s.you);
  assert.deepEqual(back.initial.opponent, s.opponent);

  // Let the AI win without forcing a timeout or surrender.
  for (s = back.initial; s.status === 'playing'; s = await back.next()) {
    if (s.prompt) back.send('resolveChoice', {promptId:s.prompt.id, skip:true});
    else if (s.turn === s.you.id && !s.waitingForChoice) back.send('endTurn');
  }
  assert.equal(s.status, 'finished');
  assert.equal(s.winner, s.aiSeat);
  assert.ok(s.turnNumber > 2);
  assert.equal(s.you.territoryCount, 0);
});

test('AI never replaces another player, and leaving a solo result releases either seat for PvP', {timeout:10000}, async t => {
  const connect = await room(t);
  const a = await connect(), b = await connect();
  await a.next();
  a.send('ready', {cardIds, name:'ともだち'});
  await a.next();
  await b.next();
  b.send('ready', solo);
  await b.next('error');
  a.ws.close();
  const alone = await b.next();
  assert.equal(alone.lobby.you.ready, false);
  assert.equal(alone.lobby.opponent.connected, false);

  for (let i = 0; i < 2; i++) {
    b.send('ready', solo);
    const start = await b.next('match_started');
    assert.equal(start.aiSeat, 0);
    assert.equal(start.you.id, 1);
    assert.equal((await b.next()).turn, 1);
    b.send('returnLobby');
    await b.next('error');
    if (i === 0) {
      // The AI's first territory card has とびだす. It must decide even
      // though this is still the human's turn, without exposing its prompt.
      b.send('setFeed', {cardId:cardIds[1]});
      await b.next();
      b.send('playCard', {cardId:cardIds[0], handIndex:0});
      const unit = (await b.next()).you.field[0];
      b.send('attack', {attackerId:unit.instanceId, skillIndex:1});
      const waiting = await b.next();
      assert.equal(waiting.prompt, null);
      assert.equal(waiting.waitingForChoice, true);
      const resolved = await b.next();
      assert.equal(resolved.turn, 1);
      assert.equal(resolved.waitingForChoice, false);
      assert.equal(resolved.opponent.field.length, 1);
    }
    b.send('surrender');
    const result = await b.next();
    assert.equal(result.status, 'finished');
    assert.equal(result.winner, 0);
    b.send('returnLobby');
    await b.next('welcome');
    const reset = await b.next();
    assert.equal(reset.status, 'waiting');
    assert.equal(reset.aiSeat, null);
    assert.equal(reset.lobby.opponent.connected, false);
    assert.equal(reset.lobby.you.turnMinutes, solo.turnMinutes);
    assert.equal(reset.you.hand.length, 0);
  }

  const other = await connect();
  await b.next();
  b.send('ready', {cardIds});
  await Promise.all([b.next(), other.next()]);
  other.send('ready', {cardIds, name:'ともだち', turnMinutes:solo.turnMinutes});
  const human = await b.next('match_started');
  assert.equal(human.aiSeat, null);
  assert.equal(human.opponent.name, 'ともだち');
  assert.equal((await other.next('match_started')).turn, human.turn);
});
