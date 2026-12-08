import {ordered,present,sum} from '../core/input.js';
import {permissions,stationOf} from '../business/directory.js';
import {measures,supplyBalance} from '../business/supply.js';
import type {Actor,BatchEntry,State} from '../business/model.js';

type Stage='waiting-for-truck'|'only-held'|'waiting-for-certificate'|'waiting-for-review'|'rejected'|'waiting-for-release'|'partially-released'|'released';
function stage(state:State,entry:BatchEntry):Stage{
  if (!entry.intakes.length) return 'waiting-for-truck';
  const counted=measures(entry);
  if (counted.accepted===0) return 'only-held';
  const released=sum(entry.releasedCertificates.map(id=>present(state.certificates,id).source.acceptedKg),'已发布量');
  if (released>=counted.accepted) return 'released';
  if (released>0) return 'partially-released';
  const filed=entry.certificates.map(id=>present(state.certificates,id));
  if (!filed.length) return 'waiting-for-certificate';
  if (filed.some(row=>row.check?.outcome==='reject')) return 'rejected';
  if (filed.every(row=>row.check?.outcome==='approve')) return 'waiting-for-release';
  return 'waiting-for-review';
}
function intakeDetail(state:State,entry:BatchEntry){
  const available=supplyBalance(state,entry.batch.id);
  const counted=measures(entry);
  const filedKg=sum(entry.certificates.map(id=>present(state.certificates,id).source.acceptedKg),'证书登记量');
  return {
    id:entry.batch.id,
    zone:entry.batch.zone,
    sharedZones:entry.sharedZones,
    source:entry.batch.supplierLot,
    supplier:entry.batch.supplier,
    pathway:entry.batch.pathway,
    expectedKg:entry.batch.expectedKg,
    status:stage(state,entry),
    acceptedKg:available.acceptedKg,
    heldKg:available.heldKg,
    awaitingKg:entry.batch.expectedKg-available.acceptedKg-available.heldKg,
    awaitingProofKg:Math.max(0,counted.accepted-filedKg),
    releasedKg:available.releasedKg,
    assignedKg:available.reservedKg+available.claimedKg,
    availableKg:available.freeKg,
    unconfirmedIntakes:entry.intakes.filter(row=>!row.consistent&&row.confirmedBy===null)
      .map(row=>row.intake.id).sort(ordered),
    certificates:entry.certificates.map(id=>{
      const current=present(state.certificates,id);
      return {
        id,
        acceptedKg:current.source.acceptedKg,
        intensity:current.source.intensity,
        check:current.check,
        filedBy:current.filedBy,
        released:entry.releasedCertificates.includes(id)
      };
    }),
    scaleTickets:entry.intakes.map(row=>({
      id:row.intake.id,
      day:row.intake.day,
      moment:row.intake.moment,
      ticket:row.intake.ticket,
      acceptedKg:row.intake.acceptedKg,
      heldKg:row.intake.heldKg,
      status:row.consistent?'counted':row.confirmedBy?'confirmed':'pending-confirmation'
    })).sort((a,b)=>ordered(a.day,b.day)||ordered(a.id,b.id))
  };
}

export function intakeDesk(state:State,actor:Actor,station:string,month:string){
  permissions(actor,['administrator','receiving','reviewer','finance'],station);
  stationOf(state,station);
  const list=[...state.batches.values()].filter(r=>r.batch.station===station&&r.batch.month===month)
    .map(r=>intakeDetail(state,r)).sort((a,b)=>ordered(a.id,b.id));
  const tally={
    'waiting-for-truck':0,'only-held':0,'waiting-for-certificate':0,'waiting-for-review':0,
    rejected:0,'waiting-for-release':0,'partially-released':0,released:0
  };
  for (const row of list) tally[row.status]++;
  return {
    station,month,stages:tally,
    figures:{
      expectedKg:sum(list.map(x=>x.expectedKg),'签收计划'),
      acceptedKg:sum(list.map(x=>x.acceptedKg),'确认签收'),
      heldKg:sum(list.map(x=>x.heldKg),'暂挂量'),
      awaitingKg:sum(list.map(x=>x.awaitingKg),'尚未签收'),
      awaitingProofKg:sum(list.map(x=>x.awaitingProofKg),'仍待回执'),
      releasedKg:sum(list.map(x=>x.releasedKg),'已发布权益'),
      availableKg:sum(list.map(x=>x.availableKg),'待分配权益')
    },
    list
  };
}
