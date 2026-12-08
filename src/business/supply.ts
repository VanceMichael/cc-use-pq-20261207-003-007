import {absent,day,fields,integer,isoTime,label,period,present,ref,requireValue,selected,sum} from '../core/input.js';
import {businessDay} from '../core/schedule.js';
import {ensureOpen,permissions,stationOf,zoneOf} from './directory.js';
import {pathways,type Batch,type BatchEntry,type Certificate,type Check,type Context,type Event,type Intake,type State} from './model.js';

export function countedIntakes(entry:BatchEntry){
  return entry.intakes.filter(row=>row.consistent||row.confirmedBy!==null).map(row=>row.intake);
}

export function measures(entry:BatchEntry){
  const intakes=countedIntakes(entry);
  return {
    accepted:sum(intakes.map(r=>r.acceptedKg),'已签收量'),
    held:sum(intakes.map(r=>r.heldKg),'暂挂量')
  };
}

export function intakeDayConsistent(state:State,batch:Batch,intake:Intake){
  const zone=zoneOf(state,batch.zone,batch.station);
  return intake.day===businessDay(intake.moment,zone.timezone);
}

export function instructBatch(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','station','zone','supplier','supplierLot','pathway','sourceRef','expectedKg','month']);
  const value:Batch={
    id:ref(v.id,'供给批次'),
    station:ref(v.station,'站点'),
    zone:ref(v.zone,'结算分区'),
    supplier:ref(v.supplier,'供应商'),
    supplierLot:ref(v.supplierLot,'供应商批号'),
    pathway:selected(v.pathway,pathways,'来源路线'),
    sourceRef:label(v.sourceRef,'采购凭据'),
    expectedKg:integer(v.expectedKg,1,100_000_000,'计划签收量'),
    month:period(v.month)
  };
  permissions(actor,['receiving'],value.station);
  const station=stationOf(state,value.station);
  zoneOf(state,value.zone,value.station);
  ensureOpen(state,value.station,value.zone,value.month);
  requireValue(value.month>=station.opened.slice(0,7),'station-month','供给月份早于开站');
  absent(state.batches,value.id);
  requireValue(![...state.batches.values()].some(({batch})=>batch.supplier===value.supplier&&
    batch.supplierLot===value.supplierLot),'supplier-lot','该供应商批次已在站点登记',409);
  return [{type:'batch-instructed',value}];
}

export function shareBatch(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['batch','zone']);
  const entry=present(state.batches,ref(v.batch,'供给批次'));
  permissions(actor,['receiving'],entry.batch.station);
  const zone=zoneOf(state,ref(v.zone,'结算分区'),entry.batch.station);
  requireValue(zone.id!==entry.batch.zone,'share-self','批次本就属于该分区',409);
  requireValue(!entry.sharedZones.includes(zone.id),'share-repeat','该分区已共享本批次',409);
  return [{type:'batch-shared',batch:entry.batch.id,zone:zone.id}];
}

export function recordIntake(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','batch','day','moment','acceptedKg','heldKg','ticket']);
  const entry=present(state.batches,ref(v.batch,'供给批次'));
  const {batch}=entry;
  permissions(actor,['receiving'],batch.station);
  const station=stationOf(state,batch.station);
  const zone=zoneOf(state,batch.zone,batch.station);
  const value:Intake={
    id:ref(v.id,'签收编号'),
    batch:batch.id,
    station:batch.station,
    day:day(v.day),
    moment:isoTime(v.moment),
    acceptedKg:integer(v.acceptedKg,0,batch.expectedKg,'签收量'),
    heldKg:integer(v.heldKg,0,batch.expectedKg,'暂挂量'),
    ticket:label(v.ticket,'磅单')
  };
  requireValue(value.day.slice(0,7)===batch.month&&value.day>=station.opened&&
    value.day<=businessDay(at,zone.timezone),
    'intake-date','签收日期须为已发生的本站业务日');
  requireValue(value.moment<=at,'intake-moment','签收时刻不能晚于登记时刻');
  requireValue(value.acceptedKg+value.heldKg>0,'intake-blank','至少有签收或暂挂数量');
  for (const other of state.batches.values()){
    requireValue(!other.intakes.some(row=>row.intake.id===value.id||
      (row.intake.station===value.station&&row.intake.ticket===value.ticket)),'intake-duplicate','签收编号或本站磅单已用',409);
  }
  const {accepted,held}=measures(entry);
  requireValue(accepted+held+value.acceptedKg+value.heldKg<=batch.expectedKg,
    'intake-quantity','签收和暂挂累计超过采购计划',409);
  return [{type:'intake-recorded',value}];
}

export function confirmIntakeDay(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['intake','note']);
  const id=ref(v.intake,'签收编号');
  let found:BatchEntry|undefined;
  let row:BatchEntry['intakes'][number]|undefined;
  for (const entry of state.batches.values()){
    row=entry.intakes.find(item=>item.intake.id===id);
    if (row){
      found=entry;
      break;
    }
  }
  requireValue(found&&row,'not-found','找不到签收记录：'+id,404);
  permissions(actor,['reviewer'],found.batch.station);
  requireValue(!row.consistent,'intake-consistent','签收时刻与营业日期一致，无需岗位确认',409);
  requireValue(row.confirmedBy===null,'intake-confirmed','签收营业日期已确认',409);
  requireValue(row.by!==actor.id,'intake-confirmer','记录与确认需要不同岗位',403);
  return [{type:'intake-day-confirmed',intake:id,batch:found.batch.id,note:label(v.note,'确认说明',400)}];
}

export function fileCertificate(state:State,{actor}:Context,raw:unknown):Event[]{
  const v=fields(raw,['id','batch','issuer','externalId','serial','acceptedKg','intensity','method','evidence']);
  const batch=present(state.batches,ref(v.batch,'供给批次'));
  permissions(actor,['receiving'],batch.batch.station);
  const value:Certificate={
    id:ref(v.id,'证书编号'),batch:batch.batch.id,
    issuer:ref(v.issuer,'出证人'),
    externalId:ref(v.externalId,'外部编号'),
    serial:ref(v.serial,'单据流水号'),
    acceptedKg:integer(v.acceptedKg,1,batch.batch.expectedKg,'证书认可量'),
    intensity:integer(v.intensity,0,1_000_000,'合成强度指标'),
    method:ref(v.method,'核算依据'),
    evidence:label(v.evidence,'证明材料索引',400)
  };
  absent(state.certificates,value.id);
  for (const other of state.certificates.values()){
    requireValue(!(other.source.issuer===value.issuer&&other.source.externalId===value.externalId)&&
      other.source.serial!==value.serial,'certificate-dup','外部证书或流水号已经登记',409);
  }
  const filed=sum(batch.certificates.map(id=>present(state.certificates,id).source.acceptedKg),'证书认可量');
  requireValue(filed+value.acceptedKg<=measures(batch).accepted,'certificate-quantity',
    '证书认可量累计不得超过实际签收量',409);
  return [{type:'certificate-filed',value}];
}

export function checkCertificate(state:State,{actor,at}:Context,raw:unknown):Event[]{
  const v=fields(raw,['certificate','outcome','note']);
  const entry=present(state.certificates,ref(v.certificate,'证书编号'));
  const batch=present(state.batches,entry.source.batch).batch;
  permissions(actor,['reviewer'],batch.station);
  requireValue(!entry.check&&entry.filedBy!==actor.id,'certificate-check',
    '证书已经复核或操作者是原登记者',409);
  const value:Check={
    signer:actor.id,
    at,
    outcome:selected(v.outcome,['approve','reject'],'复核结果'),
    note:label(v.note,'复核依据',400)
  };
  return [{type:'certificate-checked',certificate:entry.source.id,value}];
}

export function releaseBatch(state:State,{actor}:Context,raw:unknown):Event[]{
  const input=fields(raw,['batch','certificate']);
  const entry=present(state.batches,ref(input.batch,'供给批次'));
  permissions(actor,['receiving'],entry.batch.station);
  const certificate=ref(input.certificate,'证书编号');
  requireValue(entry.certificates.includes(certificate),'release-state','证书不属于本批次',404);
  requireValue(!entry.releasedCertificates.includes(certificate),'release-state','该证书只能发布一次',409);
  const proof=present(state.certificates,certificate);
  requireValue(proof.check?.outcome==='approve','release-check',
    '证书要经审核员确认才可以发布',409);
  return [{type:'batch-released',batch:entry.batch.id,certificate}];
}

export function supplyBalance(state:State,batch:string){
  const entry=present(state.batches,batch);
  const usage=new Map<string,{reservedKg:number;claimedKg:number}>();
  for (const hold of state.allocations.values()){
    if (hold.releasedNote!==null) continue;
    for (const line of hold.allocation.items){
      if (line.batch!==batch) continue;
      requireValue(entry.releasedCertificates.includes(line.certificate),'balance-certificate','分配和签收证书不一致',500);
      const current=usage.get(line.certificate)??{reservedKg:0,claimedKg:0};
      if (hold.claim) current.claimedKg+=line.kg;
      else current.reservedKg+=line.kg;
      usage.set(line.certificate,current);
    }
  }
  const certificates=entry.releasedCertificates.map(id=>{
    const source=present(state.certificates,id).source;
    const current=usage.get(id)??{reservedKg:0,claimedKg:0};
    const freeKg=source.acceptedKg-current.reservedKg-current.claimedKg;
    requireValue(freeKg>=0,'balance-negative','批次权益账为负',500);
    return {certificate:source,releasedKg:source.acceptedKg,reservedKg:current.reservedKg,claimedKg:current.claimedKg,freeKg};
  });
  const {accepted,held}=measures(entry);
  const releasedKg=sum(certificates.map(row=>row.releasedKg),'已发布量');
  const reservedKg=sum(certificates.map(row=>row.reservedKg),'占用量');
  const claimedKg=sum(certificates.map(row=>row.claimedKg),'已发量');
  return {
    certificates,
    acceptedKg:accepted,
    heldKg:held,
    releasedKg,
    reservedKg,
    claimedKg,
    freeKg:releasedKg-reservedKg-claimedKg
  };
}
