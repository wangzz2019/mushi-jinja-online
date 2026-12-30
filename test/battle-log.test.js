'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {textFile} = require('../battle-log');

const savedAt = new Date(2026,0,2,3,4,5);
const first = {id:1,name:'青い蝶',hand:[{name:'非公開カード'}]};
const second = {id:0,name:'赤い蜂'};
const match = {
  you:second,opponent:first,firstPlayerId:1,turnNumber:4,status:'playing',
  log:[
    {id:3,time:'00:00:00',message:'カブトが攻撃 🐞'},
    {id:2,time:'23:59:59',message:'「蜉蝣の閃き」を使用'},
    {id:1,time:'23:59:59',message:'対戦開始。',private:'秘密'}
  ]
};

test('the local text file preserves Japanese, time order and the original newest-first list',()=>{
  const {filename,text} = textFile(match,savedAt);
  assert.equal(filename,'蟲神器_対戦ログ_20260102_030405.txt');
  assert.match(text,/保存日時　2026\/01\/02 03:04:05/);
  assert.match(text,/先攻　青い蝶\r\n後攻　赤い蜂\r\n第4ターン　対戦中/);
  assert.deepEqual(text.split('\r\n').slice(-4),[
    '[23:59:59] 対戦開始。','[23:59:59] 「蜉蝣の閃き」を使用','[00:00:00] カブトが攻撃 🐞',''
  ]);
  assert.deepEqual(match.log.map(entry=>entry.id),[3,2,1]);
  assert.doesNotMatch(text,/非公開カード|秘密/);
});

test('both seats see the same final result, including a win by seat zero and a draw',()=>{
  for(const [winner,result] of [[0,'後攻の勝利'],[1,'先攻の勝利'],[null,'引き分け']]){
    const end = {...match,status:'finished',winner};
    const a = textFile(end,savedAt);
    const b = textFile({...end,you:first,opponent:second},savedAt);
    assert.deepEqual(a,b);
    assert.ok(a.text.includes('対戦終了　'+result));
  }
});

test('names and messages cannot insert extra log lines or change the filename',()=>{
  const name = '甲/乙\r\n<青>&赤';
  const log = [{time:'12:01:02',message:name+'\u2028が入室'}];
  const file = textFile({...match,you:{...second,name},log},savedAt);
  assert.doesNotMatch(file.filename,/[\\/:*?"<>|\r\n]/);
  assert.ok(file.text.includes('後攻　甲/乙 <青>&赤\r\n'));
  assert.ok(file.text.endsWith('[12:01:02] 甲/乙 <青>&赤 が入室\r\n'));
});
