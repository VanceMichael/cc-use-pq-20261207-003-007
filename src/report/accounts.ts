import {digest} from '../core/canonical.js';
import {ordered,present,product,requireValue,sum} from '../core/input.js';
import {demandBalance} from '../business/claims.js';
import {permissions,stationOf} from '../business/directory.js';
import {supplyBalance} from '../business/supply.js';
import type {Actor,State} from '../business/model.js';

export function supplyView(state:State,user:Actor,id:string){
  const entry=present(state.batches,id);
  permissions(user,['administrator','receiving','planner','reviewer','finance'],entry.batch.station);
  const balance=supplyBalance(state,id);
  const certificates=entry.certificates.map(certificate=>{
    const current=present(state.certificates,certificate);
    return {
      source:current.source,
      filedBy:current.filedBy,
      check:current.check,
      released:entry.releasedCertificates.includes(certificate)
    };
  });
  const intakes=entry.intakes.map(row=>({
    ...row.intake,
    recordedBy:row.by,
    status:row.consistent?'counted':row.confirmedBy?'confirmed':'pending-confirmation',
    confirmedBy:row.confirmedBy
  }));
  const assigned=[...state.allocations.values()].flatMap(hold=>{
    const matches=hold.allocation.items.filter(line=>line.batch===id);
    return matches.map(line=>({
      ...line,
      allocation:hold.allocation.id,
      demand:hold.allocation.demand,
      state:hold.releasedNote?'released':hold.claim?'issued':'reserved',
      releasedNote:hold.releasedNote,
      claim:hold.claim
    }));
  }).sort((a,b)=>ordered(a.allocation,b.allocation));
  return {
    batch:entry.batch,
    sharedZones:entry.sharedZones,
    intakes,
    certificates,
    balance:{
      acceptedKg:balance.acceptedKg,heldKg:balance.heldKg,releasedKg:balance.releasedKg,
      reservedKg:balance.reservedKg,claimedKg:balance.claimedKg,freeKg:balance.freeKg,
      certificates:balance.certificates.map(row=>({
        certificate:row.certificate.id,releasedKg:row.releasedKg,
        reservedKg:row.reservedKg,claimedKg:row.claimedKg,freeKg:row.freeKg
      }))
    },
    allocations:assigned
  };
}

export function demandView(state:State,user:Actor,id:string){
  const {demand,raisedBy}=present(state.demands,id);
  const agreement=present(state.agreements,demand.agreement);
  permissions(user,['administrator','planner','reviewer','finance','client'],demand.station,agreement.customer);
  const allocations=[...state.allocations.values()].filter(entry=>entry.allocation.demand===id)
    .sort((a,b)=>ordered(a.allocation.id,b.allocation.id))
    .map(entry=>({
      id:entry.allocation.id,
      kg:entry.allocation.kg,
      state:entry.releasedNote?'released':entry.claim?'issued':'reserved',
      claim:entry.claim
    }));
  return {demand,raisedBy,customer:agreement.customer,zone:agreement.zone,use:agreement.purpose,balance:demandBalance(state,id),allocations};
}

export function agreementView(state:State,user:Actor,id:string){
  const agreement=present(state.agreements,id);
  permissions(user,['administrator','planner','reviewer','finance','client'],agreement.station,agreement.customer);
  const byMonth=new Map<string,{requests:number;usedKg:number;issuedKg:number;openKg:number}>();
  for (const entry of state.demands.values()){
    const {demand}=entry;
    if (demand.agreement!==id) continue;
    const totals=byMonth.get(demand.month)??{requests:0,usedKg:0,issuedKg:0,openKg:0};
    const balance=demandBalance(state,demand.id);
    totals.requests++;
    totals.usedKg+=demand.kg;
    totals.issuedKg+=balance.claimedKg;
    totals.openKg+=balance.reservedKg;
    byMonth.set(demand.month,totals);
  }
  return {agreement,months:[...byMonth.entries()].sort(([a],[b])=>ordered(a,b)).map(([month,values])=>({
    month,...values,remainingAgreementKg:agreement.maxKilograms-values.usedKg
  }))};
}

export function claimView(state:State,user:Actor,id:string){
  const claim=present(state.claims,id);
  permissions(user,['administrator','planner','reviewer','finance','client'],claim.station,claim.customer);
  const included=claim.lines.map(line=>{
    const batch=present(state.batches,line.batch);
    const cert=present(state.certificates,line.certificate);
    return {
      ...line,
      batchPathway:batch.batch.pathway,
      evidenceIndex:line.evidence,
      sourceReference:batch.batch.sourceRef,
      verification:cert.check?.at??null
    };
  });
  const statement=[...state.statements.values()].find(entry=>entry.statement.lines.some(line=>line.claim===id));
  const visibleStatement=statement&&(user.role!=='client'||statement.dispatch!==null);
  return {
    ...claim,
    proof:digest(claim),
    amountUnit:'cents',
    lines:included,
    statement:visibleStatement?statement.statement.id:null
  };
}

export function zoneList(state:State,user:Actor,station:string){
  permissions(user,['administrator','receiving','planner','reviewer','finance'],station);
  stationOf(state,station);
  const zones=[...state.zones.values()].filter(zone=>zone.station===station)
    .sort((a,b)=>ordered(a.id,b.id));
  return {station,zones};
}

export function stationView(state:State,user:Actor,station:string,month:string){
  permissions(user,['administrator','receiving','planner','reviewer','finance'],station);
  const directory=stationOf(state,station);
  const batches=[...state.batches.values()].filter(entry=>entry.batch.station===station&&entry.batch.month===month);
  const balances=batches.map(entry=>supplyBalance(state,entry.batch.id));
  const demands=[...state.demands.values()].filter(entry=>entry.demand.station===station&&entry.demand.month===month);
  const claims=[...state.claims.values()].filter(claim=>claim.station===station&&claim.month===month);
  const statements=[...state.statements.values()].filter(entry=>entry.statement.station===station&&entry.statement.month===month);
  const zones=[...state.zones.values()].filter(zone=>zone.station===station)
    .sort((a,b)=>ordered(a.id,b.id))
    .map(zone=>{
      const closed=statements.filter(entry=>entry.statement.zone===zone.id)
        .sort((a,b)=>a.statement.run-b.statement.run);
      return {
        zone:zone.id,
        name:zone.name,
        timezone:zone.timezone,
        open:closed.length===0,
        statements:closed.map(entry=>entry.statement.id)
      };
    });
  return {
    station:directory.id,
    month,
    open:statements.length===0,
    zones,
    areas:{
      intakeCount:sum(batches.map(({intakes})=>intakes.length),'签收数'),
      batches:batches.length,
      heldKg:sum(balances.map(x=>x.heldKg),'暂挂量'),
      acceptedKg:sum(balances.map(x=>x.acceptedKg),'签收量'),
      availableKg:sum(balances.map(x=>x.freeKg),'可分配量'),
      reservedKg:sum(balances.map(x=>x.reservedKg),'占用量'),
      issuedKg:sum(balances.map(x=>x.claimedKg),'已发量'),
      requestedKg:sum(demands.map(x=>x.demand.kg),'需求量')
    },
    estimateCents:sum(claims.map(x=>x.dueCents),'已发预计费用'),
    statements:statements.map(entry=>entry.statement.id).sort(ordered)
  };
}

export function statementView(state:State,user:Actor,id:string){
  const entry=present(state.statements,id);
  const {statement,dispatch}=entry;
  if (user.role==='client'){
    const own=statement.lines.filter(x=>x.customer===user.customer);
    requireValue(dispatch&&own.length,'statement-scope','找不到该客户已送达的账单',404);
    return {
      id,station:statement.station,zone:statement.zone,month:statement.month,run:statement.run,
      currency:statement.currency,
      lines:own,ownKg:sum(own.map(x=>x.kg),'客户量'),ownCents:sum(own.map(x=>x.dueCents),'客户金额'),
      receipt:entry.receipts.get(user.customer!)??null
    };
  }
  permissions(user,['administrator','finance'],statement.station);
  const clients=[...new Set(statement.lines.map(x=>x.customer))].sort(ordered);
  return {
    statement,dispatch,
    accounts:clients.map(customer=>({customer,receipt:entry.receipts.get(customer)??null}))
  };
}

export function traceLine(state:State,user:Actor,id:string,claimId:string){
  const {statement,dispatch}=present(state.statements,id);
  const line=statement.lines.find(x=>x.claim===claimId);
  requireValue(line,'statement-line','账单不含该凭证',404);
  if (user.role==='client'){
    requireValue(dispatch&&line.customer===user.customer,'statement-line','账单不含该凭证',404);
  } else {
    permissions(user,['administrator','finance'],statement.station);
  }
  const claim=present(state.claims,line.claim);
  requireValue(line.proof===digest(claim)&&claim.dueCents===product(line.kg,claim.centsPerKilogram,'凭证应付'),
    'statement-drift','冻结账单和凭证不一致',500);
  return {line,claim:claimView(state,user,claimId)};
}
