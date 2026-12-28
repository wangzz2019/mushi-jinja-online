(() => {
  const $=s=>document.querySelector(s), $$=s=>[...document.querySelectorAll(s)];
  const toast=msg=>{const t=$('#toast');if(!t)return;t.textContent=msg;t.classList.add('show');clearTimeout(window.__toast);window.__toast=setTimeout(()=>t.classList.remove('show'),2200)};
  let socket,playerId=null,state=null,selectedAttacker=null,selectedCard=null;
  const send=(action,extra={})=>{if(socket?.readyState===1)socket.send(JSON.stringify({action,...extra}));else toast('サーバーに接続されていません')};
  const cardMarkup=(c,cls='')=>`<div class="insect-card ${cls}" data-card-id="${c.card_id}"><div class="card-art"><img src="${c.image_path}" alt="${c.name}" onerror="this.onerror=null;this.src='https://bsymntn.com/img/card/${c.card_id}.png'"></div><div class="card-meta"><strong>${c.name}</strong><span>コスト ${c.cost||0} · HP ${c.hp||0}</span><small>${c.skill1_name||''} ${c.skill1_damage||''}</small></div></div>`;
  const backs=n=>Array.from({length:n},()=>'<div class="territory-back"></div>').join('');
  function render(s){
    state=s;const me=s.you,op=s.opponent,myTurn=s.turn===playerId;
    const hand=$('#hand');if(hand){hand.innerHTML=me.hand.map(c=>cardMarkup(c,'hand-card')).join('');$$('#hand .hand-card').forEach(el=>el.onclick=()=>{ $$('#hand .hand-card').forEach(x=>x.classList.remove('active-card'));el.classList.add('active-card');selectedCard=el.dataset.cardId;toast(`${el.querySelector('img').alt} を選択しました`)});}
    const myField=$('.player-half .rules-field-row');if(myField){myField.innerHTML=me.field.map(x=>cardMarkup(x.card,'field-card')).join('')+Array.from({length:Math.max(0,4-me.field.length)},()=>'<div class="rules-empty"></div>').join('');$$('.player-half .field-card').forEach(el=>el.onclick=()=>{selectedAttacker=el.dataset.cardId;$$('.player-half .field-card').forEach(x=>x.classList.remove('selected'));el.classList.add('selected');toast('攻撃する虫を選択しました')});}
    const opField=$('.opponent-half .rules-field-row');if(opField){opField.innerHTML=op.field.map(x=>cardMarkup(x.card,'field-card enemy-card')).join('')+Array.from({length:Math.max(0,4-op.field.length)},()=>'<div class="rules-empty"></div>').join('');$$('.opponent-half .field-card').forEach(el=>el.onclick=()=>{if(selectedAttacker){send('attack',{attackerId:selectedAttacker,targetId:el.dataset.cardId});selectedAttacker=null}else toast('先に自分の虫を選択してください')});}
    const zones=$$('.territory-cards');if(zones[0])zones[0].innerHTML=backs(op.territoryCount);if(zones[1])zones[1].innerHTML=backs(me.territoryCount);
    const feeds=$$('.feed-cards');if(feeds[0])feeds[0].innerHTML=op.feed.map(cardMarkup).join('');if(feeds[1])feeds[1].innerHTML=me.feed.map(cardMarkup).join('');
    const energy=$('#energyText');if(energy)energy.textContent=`${me.energy} コスト`;
    const turn=$('#turnNo');if(turn)turn.textContent=String(s.turnNumber).padStart(2,'0');
    const phase=$('#phaseMessage');if(phase){const title=phase.querySelector('b'),sub=phase.querySelector('small');if(title)title.textContent=s.status==='waiting'?'対戦相手を待っています':s.status==='finished'?(s.winner===playerId?'勝利！':s.winner===null?'引き分け':'敗北'):(myTurn?'あなたのメインフェイズ':'相手のターン');if(sub)sub.textContent=s.status==='waiting'?'もう1人接続すると開始します':myTurn?'カードを選んで操作できます':'相手の操作を待っています';}
    ['#attackBtn','#feedBtn','#summonBtn','#endTurnBtn'].forEach(sel=>{const b=$(sel);if(b)b.disabled=!myTurn||s.status!=='playing'});
    const log=$('#battleLog');if(log)log.innerHTML=s.log.map(x=>`<div><time>${x.time}</time><span>${x.message}</span></div>`).join('');
  }
  function connect(){const protocol=location.protocol==='https:'?'wss':'ws';socket=new WebSocket(`${protocol}://${location.host}`);socket.onopen=()=>toast('対戦サーバーに接続しました');socket.onmessage=e=>{const m=JSON.parse(e.data);if(m.type==='welcome'){playerId=m.playerId;toast(`プレイヤー ${playerId===0?'A':'B'} として入室しました`)}else if(m.type==='state')render(m.state);else if(m.type==='error')toast(m.message)};socket.onclose=()=>toast('サーバーとの接続が切れました')}
  $('#feedBtn')?.addEventListener('click',()=>selectedCard?send('setFeed',{cardId:selectedCard}):toast('手札からエサにするカードを選択してください'));$('#summonBtn')?.addEventListener('click',()=>selectedCard?send('summon',{cardId:selectedCard}):toast('手札から場に出すカードを選択してください'));$('#endTurnBtn')?.addEventListener('click',()=>send('endTurn'));$('#attackBtn')?.addEventListener('click',()=>selectedAttacker?send('attack',{attackerId:selectedAttacker}):toast('自分の虫を選択してください'));
  $('#hand')?.addEventListener('dblclick',e=>{const el=e.target.closest('[data-card-id]');if(el)send('summon',{cardId:el.dataset.cardId})});
  $('#quitBtn')?.addEventListener('click',()=>$('#quitModal')?.classList.add('show'));$('#cancelQuit')?.addEventListener('click',()=>$('#quitModal')?.classList.remove('show'));$('#confirmQuit')?.addEventListener('click',()=>{socket?.close();$('#quitModal')?.classList.remove('show')});
  document.addEventListener('keydown',e=>{if(e.key.toLowerCase()==='a')$('#attackBtn')?.click();if(e.key==='Enter')$('#endTurnBtn')?.click()});connect();
})();
