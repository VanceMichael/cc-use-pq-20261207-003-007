import test from 'node:test';
import assert from 'node:assert/strict';
import {actors,office,station} from './helpers.js';
import {businessDay,businessMonth} from '../src/core/schedule.js';
import {settlementPreview} from '../src/business/settlement.js';
import {supplyBalance} from '../src/business/supply.js';
import {intakeDesk} from '../src/report/intake-desk.js';
import {cashBook} from '../src/report/cash-book.js';
import {audit} from '../src/report/integrity.js';
import {statementView,zoneList} from '../src/report/accounts.js';
import {packet} from '../src/report/evidence-packet.js';
import {timeline} from '../src/report/timeline.js';

const t2='2026-04-30T02:00:00.000Z';
const t3='2026-04-30T12:00:00.000Z';
const t4='2026-04-30T18:00:00.000Z';
const t5='2026-05-04T08:00:00.000Z';
const t6='2026-05-06T08:00:00.000Z';
const t7='2026-05-08T08:00:00.000Z';

function cert(id:string,batch:string,kg:number){
  return {id,batch,issuer:'cooperative',externalId:'approval-'+id,serial:'serial-'+id,
    acceptedKg:kg,intensity:190,method:'demo-method',evidence:'证明 '+id};
}
function lot(id:string,zone:string,month:string,expectedKg:number){
  return {id,station:'east',zone,supplier:'vendor',supplierLot:'ext-'+id,pathway:'waste-oil',
    sourceRef:'采购单 '+id,expectedKg,month};
}

test('周转站在两套时钟下跨月末：一区先行关账，另一区补材料后关账',()=>{
  const db=office();
  try {
    // 约定时区：本地货运按上海，境外合作航线按 UTC
    db.write('admin','add-station',station);
    db.write('admin','add-zone',{id:'local',station:'east',name:'本地货运',timezone:'Asia/Shanghai'});
    db.write('admin','add-zone',{id:'intl',station:'east',name:'境外合作航线',timezone:'UTC'});
    assert.throws(()=>db.write('admin','add-zone',{id:'bad',station:'east',name:'坏',timezone:'Mars/Base'}),/时区/);
    db.write('admin','add-agreement',{id:'contract',customer:'cargo',station:'east',zone:'local',
      validFrom:'2026-04-01',validThrough:'2026-06-30',pathways:['waste-oil'],purpose:'freight-program',
      maxKilograms:2000,maxIntensity:250,centsPerKilogram:87});
    db.write('admin','add-agreement',{id:'contract-air',customer:'air',station:'east',zone:'intl',
      validFrom:'2026-04-01',validThrough:'2026-06-30',pathways:['waste-oil'],purpose:'airline-program',
      maxKilograms:2000,maxIntensity:250,centsPerKilogram:95});
    assert.throws(()=>db.write('admin','add-agreement',{id:'nowhere',customer:'air',station:'east',zone:'void',
      validFrom:'2026-04-01',validThrough:'2026-06-30',pathways:['waste-oil'],purpose:'airline-program',
      maxKilograms:100,maxIntensity:250,centsPerKilogram:1}),/找不到/);
    db.write('recv','instruct-batch',lot('lot-local','local','2026-04',1000));
    db.write('recv','instruct-batch',lot('lot-shared','local','2026-04',500));
    db.write('recv','instruct-batch',lot('lot-intl','intl','2026-04',1000));
    db.write('recv','instruct-batch',lot('lot-intl-late','intl','2026-04',800));
    db.write('recv','instruct-batch',lot('lot-local-05','local','2026-05',1000));

    // 签收保留实时时刻与营业日期；两个口径对不上时先不计入
    db.timezone(t2);
    db.write('recv','record-intake',{id:'int-local-1',batch:'lot-local',day:'2026-04-29',
      moment:'2026-04-29T17:00:00.000Z',acceptedKg:750,heldKg:120,ticket:'磅单 local-1'});
    assert.equal(db.journal.read(state=>supplyBalance(state,'lot-local')).acceptedKg,0);
    const deskBefore=db.journal.read(state=>intakeDesk(state,actors.recv,'east','2026-04'));
    assert.deepEqual(deskBefore.list.find(row=>row.id==='lot-local')?.unconfirmedIntakes,['int-local-1']);
    assert.equal(deskBefore.list.find(row=>row.id==='lot-local')?.scaleTickets[0].status,'pending-confirmation');
    // 不能只取收到时的日期：未确认的数量不能登记证书
    assert.throws(()=>db.write('recv','file-certificate',cert('cert-local','lot-local',700)),/超过实际签收/);
    // 由岗位确认后才成立
    assert.throws(()=>db.write('recv','confirm-intake-day',{intake:'int-local-1',note:'自己确认'}),/角色/);
    db.write('review','confirm-intake-day',{intake:'int-local-1',note:'与境外签收单核对，营业日期按发送方记录'});
    assert.throws(()=>db.write('review','confirm-intake-day',{intake:'int-local-1',note:'重复'}),/已确认/);
    assert.equal(db.journal.read(state=>supplyBalance(state,'lot-local')).acceptedKg,750);
    db.write('recv','file-certificate',cert('cert-local','lot-local',700));
    db.write('review','check-certificate',{certificate:'cert-local',outcome:'approve',note:'核对'});
    db.write('recv','release-batch',{batch:'lot-local',certificate:'cert-local'});

    db.timezone(t3);
    db.write('recv','record-intake',{id:'int-shared',batch:'lot-shared',day:'2026-04-26',
      moment:'2026-04-26T06:00:00.000Z',acceptedKg:500,heldKg:0,ticket:'磅单 shared'});
    db.write('recv','record-intake',{id:'int-intl-late',batch:'lot-intl-late',day:'2026-04-28',
      moment:'2026-04-28T10:00:00.000Z',acceptedKg:400,heldKg:0,ticket:'磅单 intl-late'});
    assert.throws(()=>db.write('review','confirm-intake-day',{intake:'int-shared',note:'一致'}),/无需岗位确认/);
    db.write('recv','file-certificate',cert('cert-shared','lot-shared',500));
    db.write('review','check-certificate',{certificate:'cert-shared',outcome:'approve',note:'核对'});
    db.write('recv','release-batch',{batch:'lot-shared',certificate:'cert-shared'});
    // 共享批供给两个分区
    assert.throws(()=>db.write('recv','share-batch',{batch:'lot-shared',zone:'local'}),/本就属于/);
    db.write('recv','share-batch',{batch:'lot-shared',zone:'intl'});
    assert.throws(()=>db.write('recv','share-batch',{batch:'lot-shared',zone:'intl'}),/已共享/);
    db.write('buyer','place-demand',{id:'need',agreement:'contract',station:'east',month:'2026-04',kg:1000,memo:'本地货运'});
    db.write('air','place-demand',{id:'need-air',agreement:'contract-air',station:'east',month:'2026-04',kg:1200,memo:'境外航线'});
    db.write('planner','reserve-allocation',{id:'hold-local',demand:'need',items:[{batch:'lot-local',certificate:'cert-local',kg:450}]});
    db.write('planner','reserve-allocation',{id:'hold-local-shared',demand:'need',items:[{batch:'lot-shared',certificate:'cert-shared',kg:100}]});

    // 同一物理时刻：UTC 分区是 4 月 30 日，上海分区是 5 月 1 日
    db.timezone(t4);
    db.write('recv','record-intake',{id:'int-intl',batch:'lot-intl',day:'2026-04-30',
      moment:'2026-04-30T16:30:00.000Z',acceptedKg:600,heldKg:0,ticket:'磅单 intl'});
    db.write('recv','record-intake',{id:'int-local-05',batch:'lot-local-05',day:'2026-05-01',
      moment:'2026-04-30T16:30:00.000Z',acceptedKg:900,heldKg:0,ticket:'磅单 local-05'});
    assert.equal(businessDay('2026-04-30T16:30:00.000Z','UTC'),'2026-04-30');
    assert.equal(businessDay('2026-04-30T16:30:00.000Z','Asia/Shanghai'),'2026-05-01');
    assert.equal(businessMonth('2026-04-30T16:30:00.000Z','Asia/Shanghai'),'2026-05');
    db.write('recv','file-certificate',cert('cert-intl','lot-intl',600));
    db.write('review','check-certificate',{certificate:'cert-intl',outcome:'approve',note:'核对'});
    db.write('recv','release-batch',{batch:'lot-intl',certificate:'cert-intl'});
    db.write('planner','reserve-allocation',{id:'hold-air',demand:'need-air',items:[{batch:'lot-intl',certificate:'cert-intl',kg:300}]});
    db.write('planner','reserve-allocation',{id:'hold-air-shared',demand:'need-air',items:[{batch:'lot-shared',certificate:'cert-shared',kg:400}]});
    // 未共享的批次不能进入另一分区
    assert.throws(()=>db.write('planner','reserve-allocation',{id:'hold-air-direct',demand:'need-air',
      items:[{batch:'lot-local',certificate:'cert-local',kg:50}]}),/未共享/);
    // 已发出的权益不能在另一区再发：共享批 500kg 已被两区占完
    assert.throws(()=>db.write('planner','reserve-allocation',{id:'hold-air-over',demand:'need-air',
      items:[{batch:'lot-shared',certificate:'cert-shared',kg:50}]}),/可用量不足/);
    db.write('review','issue-claim',{id:'claim-local',allocation:'hold-local'});
    db.write('review','issue-claim',{id:'claim-local-shared',allocation:'hold-local-shared'});
    db.write('review','issue-claim',{id:'claim-air',allocation:'hold-air'});
    db.write('review','issue-claim',{id:'claim-air-shared',allocation:'hold-air-shared'});

    // 关账边界也随分区时钟：UTC 仍是 4 月，上海已是 5 月
    assert.throws(()=>db.write('finance','issue-statement',{id:'apr-intl-early',station:'east',zone:'intl',
      month:'2026-04',proof:'过早'}),/结束后/);
    const localDraft=db.journal.read(state=>settlementPreview(state,'east','local','2026-04'));
    assert.equal(localDraft.run,1);
    assert.equal(localDraft.locked,false);
    assert.deepEqual(localDraft.missing,[]);
    assert.equal(localDraft.totalKg,550);
    assert.equal(localDraft.totalCents,47850);
    db.write('finance','issue-statement',{id:'apr-local',station:'east',zone:'local',month:'2026-04',proof:localDraft.proof});
    const closed=db.journal.read(state=>statementView(state,actors.finance,'apr-local'));
    assert.equal(closed.statement?.zone,'local');
    assert.equal(closed.statement?.month,'2026-04');
    assert.equal(closed.statement?.run,1);
    assert.equal(closed.statement?.issuedAt,t4);

    // 境外分区仍缺材料：缺材料只拖住本区
    db.timezone(t5);
    const intlDraft=db.journal.read(state=>settlementPreview(state,'east','intl','2026-04'));
    assert.deepEqual(intlDraft.missing,['lot-intl-late']);
    assert.throws(()=>db.write('finance','issue-statement',{id:'apr-intl',station:'east',zone:'intl',
      month:'2026-04',proof:intlDraft.proof}),/lot-intl-late/);
    const desk=db.journal.read(state=>intakeDesk(state,actors.recv,'east','2026-04'));
    assert.equal(desk.list.find(row=>row.id==='lot-local')?.awaitingProofKg,50);
    assert.equal(desk.list.find(row=>row.id==='lot-local')?.status,'partially-released');
    const frozen=db.journal.read(state=>packet(state,actors.finance,'apr-local')).document;

    // 锁定后迟到的凭据：保留原应属日期补录，在后续账单上补列
    db.timezone(t6);
    db.write('recv','record-intake',{id:'int-local-2',batch:'lot-local',day:'2026-04-30',
      moment:'2026-04-30T15:00:00.000Z',acceptedKg:100,heldKg:0,ticket:'磅单 local-2'});
    db.write('recv','file-certificate',cert('cert-local-2','lot-local',100));
    db.write('review','check-certificate',{certificate:'cert-local-2',outcome:'approve',note:'补录核对'});
    db.write('recv','release-batch',{batch:'lot-local',certificate:'cert-local-2'});
    db.write('planner','reserve-allocation',{id:'hold-local-2',demand:'need',items:[{batch:'lot-local',certificate:'cert-local-2',kg:100}]});
    db.write('review','issue-claim',{id:'claim-local-2',allocation:'hold-local-2'});
    // 另有未完成的占用，不阻碍已成立部分进入本分区
    db.write('planner','reserve-allocation',{id:'hold-local-3',demand:'need',items:[{batch:'lot-local',certificate:'cert-local',kg:50}]});
    const suppDraft=db.journal.read(state=>settlementPreview(state,'east','local','2026-04'));
    assert.equal(suppDraft.run,2);
    assert.equal(suppDraft.locked,true);
    assert.deepEqual(suppDraft.pending,['hold-local-3']);
    assert.deepEqual(suppDraft.lines.map(line=>line.claim),['claim-local-2']);
    db.write('finance','issue-statement',{id:'apr-local-supp',station:'east',zone:'local',month:'2026-04',proof:suppDraft.proof});
    db.write('planner','release-allocation',{allocation:'hold-local-3',note:'客户取消'});
    // 既有出具单原样可查，补列单回读办理月份与业务所属区
    const original=db.journal.read(state=>statementView(state,actors.finance,'apr-local'));
    assert.deepEqual(original.statement?.lines.map(line=>line.claim),['claim-local','claim-local-shared']);
    assert.equal(original.statement?.proof,localDraft.proof);
    const supp=db.journal.read(state=>statementView(state,actors.finance,'apr-local-supp'));
    assert.equal(supp.statement?.zone,'local');
    assert.equal(supp.statement?.month,'2026-04');
    assert.equal(supp.statement?.run,2);
    const emptyDraft=db.journal.read(state=>settlementPreview(state,'east','local','2026-04'));
    assert.throws(()=>db.write('finance','issue-statement',{id:'apr-local-3',station:'east',zone:'local',
      month:'2026-04',proof:emptyDraft.proof}),/没有可以出具/);

    // 另一尚未关账的分区继续按已受理事实办理，材料补齐后关账
    db.timezone(t7);
    db.write('recv','file-certificate',cert('cert-intl-late','lot-intl-late',400));
    db.write('review','check-certificate',{certificate:'cert-intl-late',outcome:'approve',note:'补到材料'});
    db.write('recv','release-batch',{batch:'lot-intl-late',certificate:'cert-intl-late'});
    db.write('planner','reserve-allocation',{id:'hold-air-late',demand:'need-air',items:[{batch:'lot-intl-late',certificate:'cert-intl-late',kg:400}]});
    db.write('review','issue-claim',{id:'claim-air-late',allocation:'hold-air-late'});
    const intlFinal=db.journal.read(state=>settlementPreview(state,'east','intl','2026-04'));
    assert.deepEqual(intlFinal.missing,[]);
    assert.equal(intlFinal.totalKg,1100);
    db.write('finance','issue-statement',{id:'apr-intl',station:'east',zone:'intl',month:'2026-04',proof:intlFinal.proof});

    // 全站核对平衡；共享批两区合计发放不超过发布量
    const report=db.journal.read(state=>audit(state,actors.finance,'east','2026-04'));
    assert.equal(report.balanced,true);
    assert.deepEqual(report.errors,[]);
    const shared=db.journal.read(state=>supplyBalance(state,'lot-shared'));
    assert.equal(shared.claimedKg,500);
    assert.equal(shared.freeKg,0);
    // 跨月末证据：同一时刻在本地分区属于 5 月业务日
    const may=db.journal.read(state=>intakeDesk(state,actors.recv,'east','2026-05'));
    assert.ok(may.list.some(row=>row.id==='lot-local-05'&&row.scaleTickets[0].day==='2026-05-01'));
    // 既有出具单原样可查：冻结的账单与凭证指纹不变（批次后续补录的签收如实反映在证据包计量中）
    const again=db.journal.read(state=>packet(state,actors.finance,'apr-local')).document;
    assert.deepEqual(again.statement,frozen.statement);
    assert.deepEqual(again.claims.map(claim=>claim.fingerprint),frozen.claims.map(claim=>claim.fingerprint));
    // 分区与账单一览
    const zones=db.journal.read(state=>zoneList(state,actors.finance,'east'));
    assert.deepEqual(zones.zones.map(zone=>zone.id),['intl','local']);
    const cash=db.journal.read(state=>cashBook(state,actors.finance,'east','2026-04'));
    assert.deepEqual(cash.statements,['apr-intl','apr-local','apr-local-supp']);
    assert.equal(cash.totals.issuedCents,161050);
    const history=db.journal.read((state,_version,entries)=>timeline(state,actors.review,'batch','lot-local',entries,0));
    assert.ok(history.events.some(row=>row.events.some(event=>event.type==='intake-day-confirmed')));
  } finally {db.journal.close();}
});
