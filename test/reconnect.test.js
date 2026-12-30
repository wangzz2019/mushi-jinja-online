'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const WebSocket = require('ws');
const catalog = require('../mushi_cards/cards.json');
const id = name => catalog.find(c => c.name === name).card_id;
const cardIds = [id('ワラジムシ'), id('モモアカアブラムシ')];
for (const c of catalog) {
  if (c.card_type === '虫' && c.cost === 1 && !cardIds.includes(c.card_id)) cardIds.push(c.card_id);
  if (cardIds.length === 20) break;
}
cardIds[14] = id('ラミーカミキリ'); // First territory card with the deterministic shuffle.

async function lobby(t, {turn = 120000, grace = 10000} = {}) {
  const server = spawn(process.execPath, ['-e', "Math.random=()=>0.999999;require('./server')"], {
    cwd: require('node:path').join(__dirname, '..'),
    env: {...process.env, PORT: '0', TURN_LIMIT_MS: String(turn), RECONNECT_GRACE_MS: String(grace)}
  });
  const sockets = [];
  t.after(() => { for (const ws of sockets) ws.terminate(); server.kill(); });
  const [line] = await once(server.stdout, 'data');
  const url = 'ws://127.0.0.1:' + String(line).match(/localhost:(\d+)/)[1];

  async function connect(token, denied = false) {
    const ws = new WebSocket(url + (token ? '/resume' : '/'));
    sockets.push(ws);
    const closed = once(ws, 'close');
    const messages = WebSocket.createWebSocketStream(ws, {readableObjectMode: true})[Symbol.asyncIterator]();
    const send = (action, data) => ws.send(JSON.stringify({action, ...data}));
    if (token) ws.once('open', () => send('resume', {token}));
    let starts = 0;
    async function next(type = 'state') {
      for (;;) {
        const {value, done} = await messages.next();
        assert.equal(done, false, 'socket closed while waiting for ' + type);
        const m = JSON.parse(value);
        if (m.type === 'match_started' && type === 'state') { starts++; continue; }
        assert.equal(m.type, type, m.message);
        return type === 'state' ? m.state : m;
      }
    }
    if (denied) {
      await next('error');
      assert.equal((await messages.next()).done, true, 'rejected sockets must not receive state');
      return;
    }
    const welcome = await next('welcome');
    assert.ok(welcome.resumeToken);
    if (token) assert.equal(welcome.resumed, true);
    const state = await next();
    assert.equal(welcome.playerId, state.you.id);
    assert.equal(state.opponent.hand, undefined);
    return {ws, closed, send, next, token: welcome.resumeToken, state, get starts() { return starts; }};
  }

  const a = await connect(), b = await connect();
  a.state = await a.next();
  assert.notEqual(a.token, b.token);
  async function play(who, action, data) {
    who.send(action, data);
    [a.state, b.state] = await Promise.all([a.next(), b.next()]);
  }
  return {a, b, connect, play};
}

async function match(t, options) {
  const {a, b, connect, play} = await lobby(t, options);
  await play(a, 'ready', {cardIds, name: 'あお', deckName: 'あおの秘密'});
  await play(b, 'ready', {cardIds, name: 'あか', deckName: 'あかの秘密'});
  assert.equal(b.state.turn, 1);
  return {a, b, connect, play};
}

test('both players must agree on the clock before dealing, including after both are ready', {timeout: 10000}, async t => {
  const {a, b, connect, play} = await lobby(t);
  await play(a, 'ready', {cardIds, turnMinutes: 3});
  await play(b, 'setTurnMinutes', {turnMinutes: 3});
  assert.equal(a.state.lobby.timeMismatch, false);
  assert.equal(a.state.status, 'waiting'); // Only A is ready.
  await play(b, 'ready', {cardIds, turnMinutes: 5});
  for (const [client, own, other] of [[a, 3, 5], [b, 5, 3]]) {
    const {state} = client;
    assert.equal(client.starts, 0);
    assert.equal(state.status, 'waiting');
    assert.equal(state.turnDeadline, 0);
    assert.equal(state.you.hand.length, 0);
    assert.ok(state.lobby.you.ready && state.lobby.opponent.ready);
    assert.equal(state.lobby.timeMismatch, true);
    assert.equal(state.lobby.you.turnMinutes, own);
    assert.equal(state.lobby.opponent.turnMinutes, other);
  }

  await play(a, 'setTurnMinutes', {turnMinutes: 5});
  function checkTurn(number) {
    for (const {state, starts} of [a, b]) {
      assert.equal(starts, 1);
      assert.equal(state.status, 'playing');
      assert.equal(state.lobby.timeMismatch, false);
      assert.equal(state.turnNumber, number);
      assert.equal(state.turnLimitMs, 300000);
      assert.ok(state.turnRemainingMs > 299000 && state.turnRemainingMs <= 300000);
    }
  }
  checkTurn(1);
  b.send('setTurnMinutes', {turnMinutes: 1});
  await b.next('error');
  await play(b, 'endTurn');
  checkTurn(2);
  a.ws.close();
  const paused = await b.next();
  const back = await connect(a.token);
  assert.equal(back.state.turnLimitMs, 300000);
  assert.ok(back.state.turnRemainingMs <= paused.turnRemainingMs);
});

test('invalid time choices cannot ready a seat or change the two-minute default', {timeout: 10000}, async t => {
  const {a, b, play} = await lobby(t);
  for (const turnMinutes of [0, 2.5, '2', 11, null]) {
    a.send('setTurnMinutes', {turnMinutes});
    await a.next('error');
    a.send('ready', {cardIds, turnMinutes});
    await a.next('error');
  }
  await play(b, 'ready', {cardIds});
  assert.equal(a.state.lobby.you.ready, false);
  assert.equal(a.state.lobby.you.turnMinutes, 2);
  await play(a, 'ready', {cardIds});
  assert.equal(a.state.status, 'playing');
  assert.equal(b.state.turnLimitMs, 120000);
});

test('only the original seat resumes a pending territory reaction, with no extra draw or attack', {timeout: 10000}, async t => {
  const {a, b, connect, play} = await match(t);
  await play(b, 'setFeed', {cardId: cardIds[0]});
  await play(b, 'playCard', {cardId: cardIds[1], handIndex: 0});
  await play(b, 'attack', {attackerId: b.state.you.field[0].instanceId, skillIndex: 1});
  assert.match(a.state.prompt.title, /とびだす/);
  assert.ok(!JSON.stringify(b.state).includes(a.token));
  a.ws.terminate();
  const paused = await b.next();
  assert.equal(paused.paused, true);
  assert.doesNotMatch(JSON.stringify(paused), /あおの秘密/);
  assert.equal(paused.status, 'playing');
  assert.ok(paused.reconnectDeadline > paused.serverNow);
  await connect(undefined, true);
  await connect('invalid-token', true);
  const back = await connect(a.token);
  assert.equal(back.state.lobby.you.deckName, 'あおの秘密');
  assert.equal(back.state.lobby.opponent.deckName, undefined);
  assert.doesNotMatch(JSON.stringify(back.state), /あかの秘密/);
  assert.doesNotMatch(JSON.stringify(back.state.log), /の秘密/);
  assert.deepEqual(back.state.you, a.state.you);
  assert.deepEqual(back.state.opponent, a.state.opponent);
  assert.deepEqual(back.state.prompt, a.state.prompt);
  assert.equal(back.state.phase, 'main');
  assert.equal(back.state.firstPlayerId, a.state.firstPlayerId);
  assert.equal((await b.next()).waitingForChoice, true);
  back.send('resolveChoice', {promptId: a.state.prompt.id});
  const resolved = await back.next();
  assert.equal(resolved.you.field[0].card.name, 'ラミーカミキリ');
  assert.equal(resolved.you.territoryDraws, 1);
  assert.equal(resolved.opponent.field[0].turnAttacks, 1);
  assert.equal(resolved.prompt, null);
});

test('both sockets can disconnect and return without resetting or consuming the turn clock', {timeout: 10000}, async t => {
  const {a, b, connect} = await match(t, {turn: 1000});
  await delay(150);
  a.ws.close();
  const pause = await b.next();
  assert.ok(pause.turnRemainingMs > 0 && pause.turnRemainingMs < 1000);
  b.send('endTurn');
  await b.next('error');
  b.ws.close();
  await b.closed;
  await delay(1050); // Beyond the original turn deadline.
  const first = await connect(b.token);
  assert.equal(first.state.paused, true);
  assert.equal(first.state.reconnectDeadline, pause.reconnectDeadline);
  assert.equal(first.state.turnRemainingMs, pause.turnRemainingMs);
  const second = await connect(a.token);
  const resumed = await first.next();
  assert.equal(resumed.paused, false);
  assert.equal(resumed.turnNumber, 1);
  assert.deepEqual(resumed.you, b.state.you);
  assert.deepEqual(second.state.you, a.state.you);
  assert.ok(resumed.turnDeadline - resumed.serverNow <= pause.turnRemainingMs);
  const next = await second.next();
  assert.equal(next.turnNumber, 2);
  assert.equal(next.turn, 0);
  assert.equal(next.you.hand.length, 5);
});

test('a reload can replace a half-open socket without pausing its replacement', {timeout: 10000}, async t => {
  const {b, connect} = await match(t);
  const back = await connect(b.token);
  assert.equal((await b.closed)[0], 4001);
  assert.equal(back.state.paused, false);
  assert.equal(back.state.turnDeadline, b.state.turnDeadline);
  back.send('endTurn');
  assert.equal((await back.next()).turnNumber, 2);
});

test('a grace timeout awards the connected player and releases the missing seat for a new match', {timeout: 10000}, async t => {
  const {a, b, connect} = await match(t, {grace: 250});
  b.ws.close();
  assert.equal((await a.next()).paused, true);
  const finished = await a.next();
  assert.equal(finished.status, 'finished');
  assert.equal(finished.winner, 0);
  await connect(b.token, true);
  const replacement = await connect();
  assert.equal(replacement.state.status, 'waiting');
  assert.equal(replacement.state.you.hand.length, 0);
  assert.notEqual(replacement.token, b.token);
  assert.notEqual((await a.next('welcome')).resumeToken, a.token);
  assert.equal((await a.next()).lobby.you.ready, false);
  a.send('ready', {cardIds});
  await replacement.next();
  replacement.send('ready', {cardIds});
  assert.equal((await replacement.next()).status, 'playing');
  await connect(a.token, true);
  await connect(b.token, true);
});

test('a fully abandoned match frees both seats when the grace period ends', {timeout: 10000}, async t => {
  const {a, b, connect} = await match(t, {grace: 250});
  a.ws.close();
  const pause = await b.next();
  b.ws.close();
  await b.closed;
  await delay(pause.reconnectDeadline - pause.serverNow + 75);
  const fresh = await connect();
  assert.equal(fresh.state.status, 'waiting');
  assert.equal(fresh.state.winner, null);
  assert.equal(fresh.state.paused, false);
  assert.equal(fresh.state.you.hand.length, 0);
  assert.equal((await connect()).state.status, 'waiting');
});
