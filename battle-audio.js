'use strict';

const BattleAudio = (() => {
  const preference = 'mushi-jinja-sound-v1';

  function create(host, storage) {
    const AudioContext = host.AudioContext || host.webkitAudioContext;
    let enabled = !!AudioContext;
    try { enabled = enabled && storage?.getItem(preference) !== 'off'; }
    catch { /* Keep the setting in this tab if storage is blocked. */ }
    let session = null;

    async function load(context, name) {
      const response = await host.fetch('audio/' + name + '.mp3');
      if (!response.ok) return null;
      return context.decodeAudioData(await response.arrayBuffer());
    }

    function resume() {
      if (!session) return;
      const {context} = session;
      if (context.state !== 'running') {
        try { session.ready = context.resume().catch(() => false); } catch {}
      }
    }

    // A WebSocket message can't unlock sound. Start the context within the
    // player's click, even when the other player will be ready much later.
    function unlock() {
      if (!enabled) return;
      try {
        if (!session) {
          const context = new AudioContext();
          session = {
            context,
            start: load(context, 'match-start').catch(() => null),
            draw: load(context, 'territory-draw').catch(() => null)
          };
        }
        resume();
      } catch { /* An unavailable audio device must never block ready. */ }
    }

    function toggle() {
      enabled = !!AudioContext && !enabled;
      try { storage?.setItem(preference, enabled ? 'on' : 'off'); } catch {}
      if (enabled) unlock();
      else if (session) {
        const {context} = session;
        session = null;
        context.close().catch(() => {});
      }
    }

    async function play(key, count = 1) {
      const current = session;
      if (!current) return;
      const requested = Date.now();
      try {
        const [buffer] = await Promise.all([current[key], current.ready]);
        const {context} = current;
        // Drop cues that arrived before muting or during a long interruption.
        if (!buffer || session !== current || context.state !== 'running' || Date.now() - requested > 1500) return;
        const now = context.currentTime;
        for (let i = 0; i < count; i++) {
          const source = context.createBufferSource();
          source.buffer = buffer;
          source.connect(context.destination);
          source.start(now + i * 0.16);
        }
      } catch { /* Audio is optional, including when a device disconnects. */ }
    }

    function update(previous, next) {
      if (!enabled || !previous || next.status === 'waiting') return;
      // match_started and the following state describe the same transition.
      if (previous.status === 'waiting' && next.status === 'playing') return play('start');
      if (previous.status !== 'playing') return;
      const draws = side => next[side].territoryDraws - previous[side].territoryDraws;
      const count = draws('you') + draws('opponent');
      if (count > 0) return play('draw', count);
    }

    return {unlock, resume, toggle, update, get enabled() { return enabled; }, supported: !!AudioContext};
  }
  return {create};
})();
if (typeof module !== 'undefined') module.exports = BattleAudio;
