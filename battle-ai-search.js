'use strict';

const {createEngine} = require('./battle-engine');

// The search gets the same filtered view as a player. Preserve the sizes of
// hidden zones without reading the opponent's hand, either deck or face-down cards.
// Unknown draws have no playable effect. Replan after the real draw instead.
const unknown = Object.freeze({card_id:'?', name:'?', card_type:'?', color:'?', description:'', cost:0});
const blanks = count => Array(count).fill(unknown.card_id);
const WIN_NOW=1e6, WIN=9e5, DECK_OUT=8e5;
const zone = list => list.map(c=>c.faceDown ? '!?':c.card_id);

function position(state,cards) {
  const players = [];
  const turnNumber = state.turnNumber ?? 1;
  let serial = 0;
  for (const side of [state.you,state.opponent]) {
    players[side.id] = {
      id:side.id, name:side.name, phase:side.phase, energy:side.energy,
      feed:zone(side.feed), discard:zone(side.discard),
      hand:side.id===state.you.id ? zone(side.hand) : blanks(side.handCount),
      deck:blanks(side.deckCount), territory:blanks(side.territoryCount),
      field:side.field.map(u=>{
        serial=Math.max(serial,Number(u.instanceId.slice(1)));
        const status = s=>u.statuses.includes(s);
        const mods = [];
        if (status('攻撃不可')) mods.push({noAttack:1,from:turnNumber,until:turnNumber});
        if (status('次のターン攻撃不可')) mods.push({noAttack:1,from:turnNumber+1,until:turnNumber+1});
        if (status('防御効果あり')) mods.push({shield:1,from:turnNumber,until:turnNumber});
        return {
          instanceId:u.instanceId, card_id:u.card_id, ownerId:side.id, originalOwnerId:side.id,
          copyId:u.card.card_id===u.card_id ? undefined : u.card.card_id,
          entered:turnNumber-2, equipment:zone(u.equipment), mods,
          attacks:u.attacks, turnAttacks:u.turnAttacks, used:u.skills.filter(s=>s.used).map(s=>s.index),
          permanent:u.permanent, damage:u.maxHp-u.hp-u.permanent, color:u.color,
          poisoned:status('猛毒・次のダメージで破壊'), destroyAtEnd:status('ターン終了時に破壊'),
          returnAtEnd:status('ターン終了時に手札に戻る'), hideAtEnd:status('ターン終了時に裏向きで捨て札へ')
        };
      })
    };
  }
  const room = {players,status:'playing',turn:state.turn,turnNumber};
  const catalog = {get:id=>id==='?' ? unknown : cards.get(id)};
  const g = createEngine(room,catalog,()=>{},serial);
  g.refresh();
  // The view exposes totals, not private modifier / equipment bookkeeping.
  // Carry any remaining visible bonus through the current turn only.
  for (const side of [state.you,state.opponent]) {
    side.field.forEach((shown,i)=>{
      const u=players[side.id].field[i];
      if (shown.maxHp!==u.maxHp || shown.attackBonus!==u.attackBonus || shown.color!==u.color) {
        g.mod(u,{hp:shown.maxHp-u.maxHp, attack:shown.attackBonus-u.attackBonus,
          color:shown.color!==u.color ? shown.color : undefined});
      }
    });
  }
  g.refresh();
  return g;
}

function preview(g,side) {
  return {status:g.room.status, turn:g.room.turn, you:g.view(side,true),
    opponent:g.view(g.other(side),false), ...g.pending(side.id)};
}

// A bounded rollout per first move. The opponent can answer with insects
// already on the table. No hypothetical cards are added to their hand.
function rollout(g,first,rankedMoves) {
  const {room}=g, me=room.players[room.turn], enemy=g.other(me);
  function respond() {
    for (let i=0; i<4 && g.waiting() && room.status==='playing'; i++) {
      const p=g.pending(me.id).prompt ? me : enemy;
      const reply=rankedMoves(preview(g,p))[0]?.msg;
      if (!reply || g.act(p,reply)) break;
    }
    return !g.waiting() && room.status==='playing';
  }
  function follow(p,steps) {
    for (let n=0; n<steps && !g.mustEnd(); n++) {
      const options=rankedMoves(preview(g,p));
      const move=options.find(({score,msg})=>score>0 && (p===me || msg.action==='attack'));
      if (!move || g.act(p,move.msg) || !respond()) break;
    }
  }
  if (first.action==='setFeed' || first.action==='startMain') {
    if (first.action==='setFeed') g.feed(me,me.hand.splice(me.hand.indexOf(first.cardId),1)[0]);
    me.phase='main';
    me.energy=me.feed.length;
  } else if (g.act(me,first)) return -Infinity;
  if (room.status==='finished') return WIN_NOW;
  if (respond()) follow(me,2);
  if (room.status==='finished') return WIN;
  if (!g.waiting()) {
    g.endEffects();
    if (respond()) {
      if (!enemy.deck.length) return Math.sign(me.territory.length-enemy.territory.length)*DECK_OUT;
      room.turn=enemy.id;
      room.turnNumber++;
      g.draw(enemy);
      enemy.phase='main';
      enemy.energy=enemy.feed.length;
      g.beginTurn();
      if (respond()) follow(enemy,2);
    }
  }
  if (room.status==='finished') return room.winner===me.id ? WIN : -WIN;
  // Ordinary damage heals at end of turn. Value lasting board presence,
  // cards in reserve and territory, not damage totals or printed cost alone.
  const value=p=>p.territory.length*3500 + p.hand.length*230 + p.feed.length*310 +
    g.view(p,false).field.reduce((sum,u)=>sum+1000+(u.maxHp-u.permanent)/2+
      Math.max(0,...u.skills.filter(s=>!s.used).map(s=>s.damage)),0);
  return value(me)-value(enemy);
}

function lookAhead(state,cards,moves,rankedMoves) {
  // Bound CPU use on a shared server. Keep the best immediate play if a
  // position cannot be reproduced or no alternative is worth exploring.
  const choices=moves.filter(m=>m.msg.action!=='endTurn' &&
    (state.you.phase==='set' || m.score>0));
  if (choices.length<2) return moves[0].msg;
  const fieldSize=state.you.field.length+state.opponent.field.length;
  const width=Math.max(2,Math.min(8,Math.floor(32/(fieldSize+1))));
  let best=moves[0].msg, bestScore=-Infinity;
  for (const {msg,score} of choices.slice(0,width)) {
    const result=rollout(position(state,cards),msg,rankedMoves);
    if (result===WIN_NOW) return msg;
    // Break close ties in favor of the stronger immediate action.
    const total=result+score*0.04;
    if (total>bestScore) { bestScore=total; best=msg; }
  }
  return best;
}

module.exports={lookAhead};
