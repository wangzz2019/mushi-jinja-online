'use strict';

// The catalog labels both spells and equipment as 術; color distinguishes them.
// Never infer effects by matching fragments of the Japanese rules text.
const hits = new Map([
  ['塵芥虫の爆熱弾', 600], ['電気虫の稲妻', 1000],
  ['燻煙の迎撃', 400], ['稲妻の迎撃', 800],
  ['火花の嵐', 100], ['爆熱の嵐', 600], ['稲妻の嵐', 1000],
  ['五色の解放', 400], ['伏魔の蟲噛み', 500]
]);
const teamAttack = new Map([['軍隊蟻の蹂躙',500], ['百足の狂乱',300], ['飛蝗の凶相',200]]);
const insect = card => card.card_type === '虫';
const equipment = card => card.color === '強化';
const larva = card => card.name.includes('（幼虫）');
const adultName = card => card.name.replace('（幼虫）', '');
const visible = id => !id.startsWith('!');
const option = (value, label) => ({value: String(value), label});
const choice = (key, label, options, optional = false) => ({key, label, options, optional});

// Each choice refers to a position, not a card ID. Duplicate cards are distinct.
// Remove from right to left so indices keep referring to the original positions.
function takeMany(zone, indices) {
  const cards = indices.map(i => zone[i]);
  for (const i of indices.slice().sort((a,b) => b-a)) zone.splice(i, 1);
  return cards;
}
function multiple(label, options, count, run, {min = 1, validate} = {}) {
  const size = Math.max(min, Math.min(options.length, count));
  const choices = Array.from({length:size}, (_,i) =>
    choice('selection'+i, size > 1 ? label+' '+(i+1) : label, options, i >= min));
  const selected = v => choices.map(ch => v[ch.key]).filter(x => x != null && x !== '');
  return {
    choices,
    error: options.length<min ? '対象が足りません' : null,
    validate(v) {
      const selectedIds = selected(v);
      if (selectedIds.length < min) return '対象が足りません';
      if (new Set(selectedIds).size !== selectedIds.length) return '同じ対象を複数回選択できません';
      return validate?.(selectedIds);
    },
    run: v => run(selected(v))
  };
}

// Rebuild the next decision after the previous one. A dead target, a zone
// shifted by a discard, or a card drawn later cannot be selected by mistake.
function chooseRepeatedly(g, player, title, remaining, build, resolve, done) {
  if (remaining < 1) return done?.();
  const ch = build();
  if (!ch.options.length) return done?.();
  g.prompt(player, title+'（残り'+remaining+'）', [ch], false, v => {
    if (!v) return;
    resolve(v[ch.key]);
    chooseRepeatedly(g, player, title, remaining-1, build, resolve, done);
  });
}

function plan(g, p, c) {
  if (c.color !== '術') return null;
  const enemy = g.other(p);
  const now = g.room.turnNumber, next = now+1;
  // Repeated hits can finish after this physical copy reaches the discard.
  // Keep the pre-cast check for 耐性 and 嵐 throughout the whole effect.
  const source = {source:'spell', owner:p, cardId:c.card_id, repeatedSpell:p.discard.includes(c.card_id)};
  const fieldCard = u => g.creature(u);
  const zone = (where, filter, label, key='index') => g.zoneChoice(p, where, key, label, filter);
  const targets = (who, filter = () => true, key='targetId', label, optional=false) => {
    const allowed = new Set(g.spellTargets(who,p));
    return g.fieldChoice(who, key, label || (who === p ? '自分の虫' : '相手の虫'),
      u => allowed.has(u) && filter(u), optional);
  };
  const single = (who, apply, filter, label) => ({
    choices: [targets(who,filter,'targetId',label)],
    run(v) {
      const u = g.unit(who,v.targetId);
      if (u) apply(u);
    }
  });
  const simple = run => ({choices:[], run});
  const toFeed = () => { p.feed.push(c.card_id); return true; };
  const summon = (who,id,opts) => g.summon(who,id,{source:'spell',spellName:c.name,...opts});
  const destroy = (who,u) => g.destroy(who,u,source);
  const harm = (who,u,amount) => g.damage(who,u,amount,source);
  const feedColor = id => g.any('相変異') ? '無' : g.value(p,'feedColor') || g.card(id).color;
  const colors = () => new Set(p.feed.filter(visible).map(feedColor)
    .filter(color => ['赤','青','緑'].includes(color))).size;
  const pull = (where,i) => p[where].splice(Number(i),1)[0];
  const revival = spec => {
    if (!g.canRevive()) spec.error = '捨て札から場に出せません';
    if (spec.error) spec.validate = () => spec.error;
    return spec;
  };
  const unblock = u => { u.attacks = Math.max(0,u.attacks-1); };
  const discardTo = (filter,apply) => ({
    choices:[zone('discard',filter,'捨て札')],
    run(v) { apply(pull('discard',v.index)); }
  });
  const feedTo = (filter,apply) => ({
    choices:[zone('feed',filter,'エサ場')],
    run(v) { apply(pull('feed',v.index)); }
  });
  function bothSides(amount) {
    // Snapshot both sides before processing. New arrivals are not targets.
    const all = [p,enemy].flatMap(who => g.units(who).map(u => [who,u]));
    for (const [who,u] of all) {
      if (!who.field.includes(u)) continue;
      if (amount === null) destroy(who,u);
      else harm(who,u,amount);
    }
    g.endTurn();
  }

  if (hits.has(c.name)) {
    const amount = hits.get(c.name);
    const repeats = c.name === '五色の解放' ? Number(colors() === 3) :
      !source.repeatedSpell ? 0 : c.name === '火花の嵐' ? 2 : ['爆熱の嵐','稲妻の嵐'].includes(c.name) ? 1 : 0;
    // 亀虫の盾甲冑 protects the unit, not the rest of the field. A later hit
    // can still target another insect and offer a fresh defense.
    const protectedUnits=new Set();
    function strike(u,remaining) {
      if (!u) return;
      const proceed=immune=>{
        if (immune) protectedUnits.add(u);
        if (c.name === '伏魔の蟲噛み') {
          const sameName = g.units(enemy).filter(t => fieldCard(t).name === fieldCard(u).name);
          for (const t of sameName) if (!protectedUnits.has(t)) harm(enemy,t,amount);
        } else if (!immune) harm(enemy,u,amount);
        if (remaining>0) g.prompt(p,c.name+'（残り'+remaining+'）',[targets(enemy)],false,
          v=>strike(g.unit(enemy,v.targetId),remaining-1));
      };
      if (protectedUnits.has(u)) proceed(true);
      else if (!g.defend(enemy,u,proceed)) proceed(false);
    }
    return {handlesDefense:true,choices:[targets(enemy)],run(v){ strike(g.unit(enemy,v.targetId),repeats); }};
  }
  switch (c.name) {
    case '供物の封印': {
      const feed = zone('feed',() => true,'裏向きにするエサ').options;
      const opts = feed.map(({value,label}) => choice('feed'+value,label,[option('flip','裏向きにする')],true));
      return {
        choices:[targets(enemy), ...opts],
        run(v) {
          const selected = feed.filter(o => v['feed'+o.value] === 'flip');
          for (const o of selected) g.flip(p,'feed',Number(o.value));
          harm(enemy,g.unit(enemy,v.targetId),200*selected.length);
        }
      };
    }
    case '封印の怨念':
      return single(enemy,u => harm(enemy,u,100*p.feed.filter(id => !visible(id)).length));
    case '息吹の解放':
      return {
        choices:[targets(enemy),choice('spend','支払う追加コスト',
          Array.from({length:p.energy+1}, (_,i) => option(i,i+' コスト（'+(300*i)+' ダメージ）')))],
        validate(v, cost = 0) { if (Number(v.spend)+cost>p.energy) return 'コストが足りません'; },
        run(v) {
          const spend = Math.min(p.energy,Number(v.spend));
          p.energy -= spend;
          harm(enemy,g.unit(enemy,v.targetId),300*spend);
        }
      };
    case '水月の激流': return simple(() => bothSides(300));
    case '神楽の烈風': return simple(() => bothSides(1200));
    case '草薙の劫火': return simple(() => bothSides(null));
    case '蠱毒の祟り': return single(enemy,u => bothSides(u.permanent),u => u.permanent>0);
    case '退魔の蚊遣り火': return single(enemy,u => destroy(enemy,u));
    case '断界の虫送り': return single(enemy,u => g.leave(enemy,u,'feed',true));
    case '常闇の繭籠もり': return {
      ...single(enemy,u => g.leave(enemy,u,'deck')),
      cost: c.cost-colors()
    };
    case '刺蠅の血盟': {
      const territories = p.territory.map((id,i) =>
        option(i,'縄張り '+(i+1)+(id.startsWith('+')?' '+g.card(id).name:'')));
      return {
        choices:[targets(enemy), ...[1,2].map(i =>
          choice('territory'+i,'コストの代わりに捨てる縄張り '+i,territories,true))],
        cost(v) { return v.territory1 && v.territory2 ? 0 : c.cost; },
        validate(v) {
          if (v.territory1 || v.territory2) {
            if (!v.territory1 || !v.territory2 || v.territory1 === v.territory2)
              return '代わりに支払う場合は異なる縄張りを2枚選んでください';
          }
        },
        onPay(v) {
          if (v.territory1 && v.territory2) {
            const ids = takeMany(p.territory,[v.territory1,v.territory2]);
            p.discard.push(...ids.map(id => g.card(id).card_id));
          }
        },
        run(v) {
          destroy(enemy,g.unit(enemy,v.targetId));
        }
      };
    }
    case '半死の道連れ':
      return simple(() => {
        const resolveSide = (who,done) => {
          const remaining = new Set(g.units(who));
          chooseRepeatedly(g,who,c.name,Math.ceil(remaining.size/2),
            () => g.fieldChoice(who,'targetId','破壊する自分の虫',u => remaining.has(u)),
            id => {
              const u = g.unit(who,id);
              if (u) { remaining.delete(u); destroy(who,u); }
            },done);
        };
        resolveSide(p,() => resolveSide(enemy));
      });
    case '四柱の間引き':
      return simple(() => {
        const trim = (who,done) => chooseRepeatedly(g,who,c.name,who.hand.length-4,
          () => g.zoneChoice(who,'hand','index','捨てる手札'),
          index => {
            if (who===enemy) g.discardByOpponent(who,Number(index));
            else who.discard.push(who.hand.splice(Number(index),1)[0]);
          },done);
        trim(p,() => trim(enemy));
      });
    case '蛹の冬籠り':
      return {choices:[zone('hand',() => true,'捨てる手札')],run(v) { p.discard.push(pull('hand',v.index)); }};
    case '軍隊蟻の蹂躙':
    case '百足の狂乱':
    case '飛蝗の凶相':
    case '怒濤の黒山':
      return simple(() => {
        const troop = g.units(p);
        const attack = teamAttack.get(c.name) ??
          troop.reduce((n,u) => n+1+u.equipment.length,0)*100;
        for (const u of troop) g.mod(u,{attack});
      });
    case '金色の顎門': return single(p,u => g.mod(u,{attack:500}));
    case '金色の腕': return single(p,u => g.mod(u,{hp:800},next));
    case '術弾きの結界': return single(p,u => g.mod(u,{spellImmune:1},next));
    case '蟲封じの蛍袋':
      return single(enemy,u => {
        g.mod(u,{noAttack:1},next,next);
        g.log(fieldCard(u).name+' #'+u.instanceId+' は次のターン攻撃不可');
      });
    case '楠葉の護符': return single(p,u => g.mod(u,{hidden:1},next));
    case '蟷螂の構え': return single(p,unblock,u => u.attacks>0,'攻撃済みの虫');
    case '毒の追い打ち': return single(p,unblock,u => {
      const card = fieldCard(u);
      return u.attacks>0 && [card.skill1_name,card.skill2_name].some(skill => skill?.includes('毒'));
    },'毒の技を持つ攻撃済みの虫');
    case '蟲術の息吹': return simple(() => { g.buff(p,{spellDiscount:1}); });
    case '土蜘蛛の地固め': return simple(() => { g.buff(p,{equipmentDiscount:1}); });
    case '鬼蜘蛛の金縛り': return simple(() => { g.buff(enemy,{spellTax:1},next,next); });
    case '砂鉄の砂嵐': return simple(() => { g.buff(enemy,{attackTax:1},next,next); });
    case '蟲術の演舞': return simple(() => { g.buff(enemy,{counterSpell:1},next,next); });
    case '蟲装の演舞': return simple(() => { g.buff(enemy,{counterEquipment:1},next,next); });
    case '宝石虫の置き土産': return simple(() => { g.buff(p,{killToFeed:1},next,next); });
    case '蚕の口封じ': return simple(() => { g.buff(enemy,{noPassive:1},next); });
    case '蟲祓いの煙幕': return simple(() => { g.buff(enemy,{blockJump:1}); });
    case '飛蝗の待ち伏せ':
      return simple(() => { if (p.territory.length) g.buff(p,{grasshopperJump:1},Infinity); });
    case '花蝶の幻舞':
      return simple(() => {
        if (p.feed.some(id => visible(id) && larva(g.card(id)))) g.buff(p,{emergeDiscount:3});
      });
    case '蟲の息吹': return simple(toFeed);
    case '蜜蝋の壁':
      return simple(() => { p.territory.push('+'+c.card_id); return true; });
    case '藪蚊の密約':
      return {
        choices:[],
        validate() { if (!p.territory.length) return '縄張りがありません'; },
        run() { g.territory(p,{allowJump:false}); }
      };
    case '斑猫の手招き': return feedTo(insect,id => p.hand.push(id));
    case '蟻の収穫': return feedTo(card => !insect(card),id => p.hand.push(id));
    case '虹の架け橋': return discardTo(insect,id => p.hand.push(id));
    case '白蟻の収穫':
    case '甲冑の鍛冶': {
      const where = c.name === '白蟻の収穫' ? 'feed' : 'discard';
      const filter = x => equipment(x) && (where==='feed' || /甲冑|贋作/.test(x.name));
      return multiple('手札に戻す強化カード',zone(where,filter,'強化カード').options,2,
        ids => { p.hand.push(...takeMany(p[where],ids)); });
    }
    case '葉切蟻の野良仕事':
      return {
        choices:[zone('feed',() => true,'手札に戻すエサ')],
        run(v) { p.hand.push(pull('feed',v.index)); return toFeed(); }
      };
    case '腐葉の沃土':
      return multiple('捨て札からエサ場へ',zone('discard',() => true,'捨て札').options,2,
        ids => { p.feed.push(...takeMany(p.discard,ids).map(id => '!'+id)); }, {min:2});
    case '神木の息吹':
      return {
        choices:[g.zoneChoice(p,'discard','index','追加で裏向きに置くエサ',() => true,true)],
        run(v) {
          p.energy += 6;
          toFeed();
          if (v.index != null) p.feed.push('!'+pull('discard',v.index));
          return true;
        }
      };
    case '衣蛾の虫喰み': {
      const hidden = p.feed.flatMap((id,i) => visible(id) ? [] : [option(i,'裏向きのエサ '+(i+1))]);
      return multiple('表向きにするエサ',hidden,3,ids => {
        for (const i of ids) g.flip(p,'feed',Number(i));
      });
    }
    case '宿命の影写し': {
      const options = zone('feed',card => insect(card) && card.cost<=p.energy,'場に出すエサ場の虫');
      return {
        choices:[options],
        validate(v, cost = 0) {
          if (g.card(p.feed[v.index]).cost + cost > p.energy) return 'コストが足りません';
        },
        run(v) {
          const id = pull('feed',v.index);
          p.energy -= g.card(id).cost;
          summon(p,id);
          p.feed.push('!'+c.card_id);
          return true;
        }
      };
    }
    case '蜉蝣の閃き': return feedTo(insect,id => summon(p,id,{destroyAtEnd:true}));
    case '玉響の蠢き': return {
      choices:[zone('hand',insect,'手札から場に出す虫')],
      reveal:v => p.hand[v.index],
      run(v) { summon(p,pull('hand',v.index),{destroyAtEnd:true}); }
    };
    case '冥府の導き': return revival(discardTo(insect,id => summon(p,id,{hideAtEnd:true})));
    case '若虫の転生': {
      const adults = new Set(g.units(p).map(fieldCard).filter(x => !larva(x)).map(x => x.name));
      return revival(discardTo(card => insect(card) && larva(card) && adults.has(adultName(card)),
        id => summon(p,id,{noAttack:true})));
    }
    case '小蠅の落とし子':
    case '女王蜂の匂い袋':
    case '瀬戸際の虫時雨': {
      const where = c.name === '小蠅の落とし子' ? 'discard' : c.name === '女王蜂の匂い袋' ? 'hand' : 'feed';
      const filter = card => insect(card) && (where==='discard' ? card.cost<=1 :
        where==='hand' ? /^[^。]*バチ科/.test(card.description) : true);
      const spec = multiple('場に出す虫',zone(where,filter,'虫').options,2,ids => {
        const opts = where==='discard' ? {noAttack:true} : {destroyAtEnd:true};
        for (const id of takeMany(p[where],ids)) summon(p,id,opts);
      }, {validate(ids) {
        if (where==='feed' && new Set(ids.map(i => feedColor(p.feed[i]))).size>1)
          return '同じ色の虫を選んでください';
      }});
      return where==='discard' ? revival(spec) : spec;
    }
    case '贄虫の転生':
      return single(p,u => {
        g.leave(p,u,'deck');
        // The original insect is now in the deck, so one pass suffices.
        const limit = p.deck.length;
        for (let i=0; i<limit; i++) {
          const id = p.deck.shift();
          const card = g.card(id);
          g.log('公開：'+card.name);
          if (insect(card)) { summon(p,id); break; }
          p.deck.push(id);
        }
      });
    case '蠱毒の因果':
    case '蠱毒の輪廻':
      return simple(() => {
        const cycle = c.name === '蠱毒の輪廻';
        if (cycle) p.deck.push(c.card_id);
        const id = g.draw(p);
        if (!id) return cycle;
        const card = g.card(id);
        g.log('公開：'+card.name);
        if (insect(card)) {
          p.hand.splice(p.hand.lastIndexOf(id),1);
          summon(p,id,{destroyAtEnd:!cycle});
        } else if (cycle) {
          p.hand.splice(p.hand.lastIndexOf(id),1);
          if (id === c.card_id) p.feed.push(id);
          else {
            const decisions = [option('hand','手札に加える'),option('feed','エサ場に置く'),option('use','使用する')];
            g.prompt(p,c.name,[choice('where',card.name,decisions)],false,v => {
              if (v?.where==='feed') p.feed.push(id);
              else if (v?.where==='use') g.playFree(p,id);
              else p.hand.push(id);
            });
          }
        }
        return cycle;
      });
    case '白夜の羽化':
    case '極夜の羽化':
    case '繚乱の足掻き':
    case '叛逆の蛮勇':
    case '怨霊の虫送り': {
      const who = c.name==='怨霊の虫送り' ? enemy : p;
      const emerge = c.name.includes('羽化');
      const swapHand = c.name==='繚乱の足掻き';
      const from = who===enemy ? 'feed' : swapHand || c.name==='白夜の羽化' ? 'hand' : 'discard';
      const dest = c.name==='白夜の羽化' ? 'feed' : from;
      const options = [];
      const lookup = new Map();
      for (const u of g.spellTargets(who,p)) {
        const original = fieldCard(u);
        if (emerge && !larva(original)) continue;
        who[from].forEach((id,i) => {
          if (!visible(id)) return;
          const card = g.card(id);
          if (!insect(card) || (emerge && card.name!==adultName(original))) return;
          if (swapHand && card.cost!==g.card(u.card_id).cost) return;
          const pair = u.instanceId+'|'+i;
          lookup.set(pair,{u,i});
          options.push(g.cardOption(pair,original.name+' #'+(who.field.indexOf(u)+1)+' → '+card.name+' #'+(i+1),
            who,from,id,u));
        });
      }
      const spec = {
        choices:[choice('pair','入れ替える虫',options)],
        reveal:swapHand ? v=>p.hand[lookup.get(v.pair).i] : undefined,
        enemyTarget:v=>who===enemy ? lookup.get(v.pair)?.u : undefined,
        run(v) {
          const {u,i} = lookup.get(v.pair);
          const id = who[from].splice(i,1)[0];
          g.leave(who,u,dest);
          summon(who,id,{noAttack:swapHand || c.name==='叛逆の蛮勇'});
        }
      };
      return from==='discard' ? revival(spec) : spec;
    }
    case '螻蛄の七芸':
    case '埋葬虫の野辺送り':
    case '捨て身の兜投げ':
    case '鉦叩の歌念仏':
    case '閻魔虫の斬砕剣': {
      const move = c.name==='螻蛄の七芸', ready = c.name==='閻魔虫の斬砕剣';
      const strike = c.name==='捨て身の兜投げ';
      const removeEnemyGear = c.name==='埋葬虫の野辺送り';
      const who = removeEnemyGear ? enemy : p;
      const cards = new Map();
      const options = [];
      // Destroying an attachment doesn't target its host or trigger its spell defense.
      for (const u of ready ? g.spellTargets(p,p) : g.units(who)) {
        if (ready && !u.attacks) continue;
        u.equipment.forEach((id,i) => {
          const key = u.instanceId+'|'+i;
          cards.set(key,{u,i,id});
          options.push(g.cardOption(key,g.card(id).name+' '+(i+1)+' ・ '+fieldCard(u).name+' #'+u.instanceId,
            who,'equipment',id,u));
        });
      }
      const choices = [choice('gear',removeEnemyGear ? '破壊する相手の強化カード' : '強化カード',options)];
      if (move) choices.push(targets(p,undefined,'targetId','付け替え先の虫'));
      if (strike) choices.push(targets(enemy,undefined,'targetId','700ダメージを与える相手の虫',true));
      return {
        choices,
        validate(v) {
          if (move) {
            const {u,id} = cards.get(v.gear);
            const host = g.unit(p,v.targetId);
            if (host === u || !g.canAttach(p,host,id)) return 'その虫には付け替えられません';
          }
        },
        run(v) {
          const {u,i,id} = cards.get(v.gear);
          if (!who.field.includes(u) || u.equipment[i]!==id) return;
          g.detach(who,u,i,move ? null : 'discard');
          if (removeEnemyGear) {
            g.log(g.card(id).name+' を破壊（'+fieldCard(u).name+' #'+u.instanceId+'）');
            return;
          }
          if (move) g.attach(p,g.unit(p,v.targetId),id);
          else if (ready) unblock(u);
          else if (strike) {
            if (v.targetId) harm(enemy,g.unit(enemy,v.targetId),700);
          } else return toFeed();
        }
      };
    }
    case '拝虫の豪斬剣':
    case '剣舞天翔の刹那': {
      const extra = c.name==='拝虫の豪斬剣';
      const where = extra ? 'discard' : 'feed';
      const pairs = new Map();
      const options = [];
      for (const u of g.spellTargets(p,p)) {
        if (extra && !u.attacks) continue;
        p[where].forEach((id,i) => {
          if (!visible(id)) return;
          const gear = g.card(id);
          if (!equipment(gear) || (extra && gear.cost>3) || !g.canAttach(p,u,id)) return;
          const key = i+'|'+u.instanceId;
          pairs.set(key,{i,u});
          options.push(g.cardOption(key,gear.name+' #'+(i+1)+' → '+fieldCard(u).name+' #'+u.instanceId,
            p,where,id,u));
        });
      }
      return multiple('つける強化カードと虫',options,extra?1:2,keys => {
        const picks = keys.map(k => pairs.get(k));
        const ids = takeMany(p[where],picks.map(x => x.i));
        picks.forEach(({u},n) => {
          g.attach(p,u,ids[n],{destroyAtEnd:extra});
          if (extra) unblock(u);
        });
      }, {validate(keys) {
        const picks = keys.map(k => pairs.get(k));
        if (new Set(picks.map(x => x.i)).size !== keys.length) return '異なる強化カードを選んでください';
        if (new Set(picks.map(x => x.u)).size !== keys.length) return '異なる虫を選んでください';
      }});
    }
    default: return null;
  }
}

// Share printed values with the opponent's evaluator without exposing the maps.
module.exports = {plan, hitDamage: name => hits.get(name), teamBonus: name => teamAttack.get(name)};
