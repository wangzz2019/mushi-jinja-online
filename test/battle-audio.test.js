'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const BattleAudio = require('../battle-audio');

const state = (you = 0, opponent = 0, status = 'playing', turnNumber = 1) => ({
  status, turnNumber, you: {territoryDraws: you}, opponent: {territoryDraws: opponent}
});
const lobby = state(0, 0, 'waiting');

function device() {
  const played = [];
  const settings = new Map();
  const storage = {getItem: k => settings.get(k), setItem: (k, v) => settings.set(k, v)};
  class AudioContext {
    state = 'suspended';
    currentTime = 1;
    async resume() { this.state = 'running'; }
    async close() { this.state = 'closed'; }
    async decodeAudioData(bytes) { return bytes; }
    createBufferSource() {
      return {connect() {}, start(at) { played.push({file: this.buffer, at}); }};
    }
  }
  const host = {AudioContext, fetch: async path => ({ok: true, arrayBuffer: async () => path})};
  return {host, storage, played, audio: BattleAudio.create(host, storage)};
}

test('start plays once across match_started and state, never on an initial snapshot', async () => {
  const {audio, played} = device();
  audio.unlock();
  await audio.update(null, state(2));
  await audio.update(lobby, state());
  await audio.update(state(), state());
  assert.deepEqual(played.map(x => x.file), ['audio/match-start.mp3']);
  await audio.update(state(1, 2, 'finished'), lobby);
  await audio.update(lobby, state());
  assert.equal(played.length, 2);
});

test('the opening replaces the ordinary cue and each handoff plays once before repaint', async () => {
  const {audio, played} = device();
  audio.unlock();
  const first = state(), second = state(0, 0, 'playing', 2);
  await audio.update(lobby, first);
  await audio.update(first, {...first, phase: 'main'});
  const cue = audio.update(first, second);
  assert.equal(played.at(-1).file, 'audio/turn-start.mp3');
  await cue;
  await audio.update(second, {...second, phase: 'set'});
  await audio.update(second, {...second, turnNumber: 3});
  assert.deepEqual(played.map(x => x.file),
    ['audio/match-start.mp3', 'audio/turn-start.mp3', 'audio/turn-start.mp3']);
});

test('a decided match sounds once for either winning seat, even across a turn boundary', async () => {
  for (const winner of [0, 1]) {
    const {audio, played} = device();
    audio.unlock();
    const result = {...state(), status: 'finished', winner, turnNumber: 2};
    await audio.update(state(), result);
    await audio.update(result, {...result});
    await audio.update(null, result);
    await audio.update(result, lobby);
    assert.deepEqual(played.map(x => x.file), ['audio/match-end.mp3']);
  }
});

test('waiting for a reconnect is quiet but the eventual win sounds once', async () => {
  const {audio, played} = device();
  audio.unlock();
  const paused = {...state(), paused: true};
  await audio.update(state(), paused);
  assert.equal(played.length, 0);
  await audio.update(paused, {...state(), status: 'finished', winner: 0});
  assert.deepEqual(played.map(x => x.file), ['audio/match-end.mp3']);
});

test('paused turns, resume, initial snapshots, mute and draws without a winner stay quiet', async () => {
  const {audio, played} = device();
  audio.unlock();
  const first = state(), second = state(0, 0, 'playing', 2);
  await audio.update(null, second);
  await audio.update(first, {...first, paused: true});
  await audio.update({...first, paused: true}, first);
  await audio.update(first, {...second, status: 'finished', winner: null});
  audio.toggle();
  await audio.update(first, second);
  await audio.update(second, {...second, status: 'finished', winner: 1});
  assert.deepEqual(played, []);
});

test('an effect that draws territory and ends a turn keeps both sounds', async () => {
  const {audio, played} = device();
  audio.unlock();
  await audio.update(state(), state(1, 0, 'playing', 2));
  assert.deepEqual(played.map(x => x.file).sort(), ['audio/territory-draw.mp3', 'audio/turn-start.mp3']);
});

test('both seats hear actual draws, with successive cards spaced apart', async () => {
  const {audio, played} = device();
  audio.unlock();
  await audio.update(state(), state(0, 2));
  assert.equal(played.length, 2);
  assert.ok(played[1].at > played[0].at);
  await audio.update(state(0, 2), state(0, 2));
  await audio.update(state(0, 2), state(1, 2, 'finished'));
  assert.deepEqual(played.map(x => x.file), Array(3).fill('audio/territory-draw.mp3'));
});

test('muting cancels a pending cue, persists across reloads and stays local', async () => {
  const {host, storage, audio, played} = device();
  audio.unlock();
  const pending = audio.update(lobby, state());
  audio.toggle();
  await pending;
  const reloaded = BattleAudio.create(host, storage);
  assert.equal(reloaded.enabled, false);
  assert.equal(device().audio.enabled, true);
  reloaded.unlock();
  await reloaded.update(state(), state(1));
  assert.equal(played.length, 0);
  reloaded.toggle();
  await reloaded.update(state(1), state(2));
  assert.equal(played.length, 1);
});

test('a missing file or denied browser features do not break a match', async () => {
  const {host, played} = device();
  const blocked = () => { throw new Error('denied'); };
  const audio = BattleAudio.create({}, {getItem: blocked, setItem: blocked});
  assert.equal(audio.supported, false);
  audio.unlock();
  await audio.update(lobby, state());
  const fetch = host.fetch;
  host.fetch = path => path.includes('match-start') ? Promise.reject(new Error('offline')) : fetch(path);
  const partial = BattleAudio.create(host);
  partial.unlock();
  await partial.update(lobby, state());
  await partial.update(state(), state(1));
  assert.deepEqual(played.map(x => x.file), ['audio/territory-draw.mp3']);
});
