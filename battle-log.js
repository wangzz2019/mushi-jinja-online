'use strict';

const BattleLog = (() => {
  const pad = n => String(n).padStart(2,'0');
  const line = value => String(value).replace(/[\r\n\u2028\u2029\0]+/g,' ');

  function textFile({log,you,opponent,firstPlayerId,turnNumber,status,winner}, now = new Date()) {
    const date = [now.getFullYear(),pad(now.getMonth()+1),pad(now.getDate())];
    const time = [now.getHours(),now.getMinutes(),now.getSeconds()].map(pad);
    const [first,second] = you.id===firstPlayerId ? [you,opponent] : [opponent,you];
    const result = winner==null ? '引き分け' : (winner===first.id ? '先攻' : '後攻')+'の勝利';
    const lines = [
      '蟲神器 Online　対戦ログ',
      '保存日時　'+date.join('/')+' '+time.join(':'),
      '先攻　'+line(first.name),
      '後攻　'+line(second.name),
      '第'+turnNumber+'ターン　'+(status==='finished' ? '対戦終了　'+result : '対戦中'),
      '',
      '対戦記録（古い順・'+log.length+'件）'
    ];
    // The server sends newest first. Timestamps may tie or cross midnight.
    for (let i=log.length-1; i>=0; i--) {
      const entry = log[i];
      lines.push('['+line(entry.time)+'] '+line(entry.message));
    }
    return {
      filename:'蟲神器_対戦ログ_'+date.join('')+'_'+time.join('')+'.txt',
      text:lines.join('\r\n')+'\r\n'
    };
  }
  return {textFile};
})();
if (typeof module !== 'undefined') module.exports = BattleLog;
