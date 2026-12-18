import test from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as settle } from 'node:timers/promises';
import { createBatchQueue, mergeBatchEvents } from '../ui/src/features/batchProgress.ts';

const start = {id:'scan-a',status:'running',total:300,rows:[],currentGame:'First'};
const row = index => ({taskId:start.id,status:'running',index,dir:'D:/Games/'+index,
  row:{name:'Game '+index},currentGame:null});

test('a burst of scan results is folded once, in order, without mutating a previous snapshot', t => {
  t.mock.timers.enable({apis:['setTimeout']});
  const snapshots=[];
  const queue=createBatchQueue(value=>snapshots.push(value), async()=>{throw Error('Unexpected resync');});
  queue.receive(row(1));
  queue.start(start);
  for(let index=2;index<=300;index++) queue.receive(row(index));
  queue.receive({...row(300),dir:'bad'});
  queue.receive({...row(1),taskId:'other'});
  assert.equal(snapshots.length,1);
  t.mock.timers.tick(40);
  assert.equal(snapshots.length,2);
  assert.equal(start.rows.length,0);
  assert.equal(snapshots[0].rows.length,1);
  assert.deepEqual(snapshots[1].rowDirs,Array.from({length:300},(_,i)=>row(i+1).dir));
  queue.close();
});

test('a delayed resync cannot turn a finished, stopped or failed task back into progress', async () => {
  for (const status of ['done','stopped','error']) {
    const pending=Promise.withResolvers();
    const snapshots=[];
    const queue=createBatchQueue(task=>snapshots.push(task),()=>pending.promise);
    queue.receive(row(2)); // missed event 1 triggers a snapshot read
    queue.start(start);
    queue.receive(row(3));
    const final={...start,status,rows:[row(1).row,row(2).row,row(3).row]};
    queue.receive({taskId:start.id,status,task:final});
    assert.equal(snapshots.at(-1),final);
    pending.resolve({...start,rows:[row(1).row]});
    await settle();
    queue.receive(row(4));
    assert.equal(snapshots.length,2);
    assert.equal(snapshots.at(-1),final);
    queue.close();
  }
});

test('snapshot repair retains a queued tail and legacy row directories stay aligned', async () => {
  const pending=Promise.withResolvers(), snapshots=[];
  const queue=createBatchQueue(task=>snapshots.push(task),()=>pending.promise);
  queue.receive(row(2));
  queue.start(start);
  queue.receive(row(3));
  pending.resolve({...start,rows:[row(1).row,row(2).row]});
  await settle();
  assert.deepEqual(snapshots.at(-1).rowDirs,['','',row(3).dir]);
  assert.equal(snapshots.at(-1).rows[2].name,'Game 3');
  queue.close();
  queue.receive(row(4));
  assert.equal(snapshots.length,2);
  assert.equal(mergeBatchEvents(start,[row(2)]).gap,true);
});
