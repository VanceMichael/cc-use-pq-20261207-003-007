import {ordered,present,product,sum} from '../core/input.js';
import {demandBalance} from '../business/claims.js';
import {agreementFor,permissions} from '../business/directory.js';
import type {Actor,Agreement,BatchEntry,State} from '../business/model.js';
import {countedIntakes,supplyBalance} from '../business/supply.js';

interface Window {
  from:string;
  to:string;
}

function eligibility(state:State,entry:BatchEntry,agreement:Agreement,window:Window){
  const balance=supplyBalance(state,entry.batch.id);
  const reasons:string[]=[];
  if (entry.batch.zone!==agreement.zone&&!entry.sharedZones.includes(agreement.zone)) reasons.push('zone-not-shared');
  if (!agreement.pathways.includes(entry.batch.pathway)) reasons.push('pathway-not-in-agreement');
  if (!balance.certificates.length) reasons.push('certificate-not-released');
  const passing=balance.certificates.filter(row=>row.certificate.intensity<=agreement.maxIntensity);
  if (balance.certificates.length&&!passing.length) reasons.push('intensity-above-limit');
  const within=countedIntakes(entry).filter(item=>item.day>=window.from&&item.day<=window.to);
  const acceptedWithin=sum(within.map(item=>item.acceptedKg),'期间内签收');
  if (balance.acceptedKg>acceptedWithin) reasons.push('accepted-outside-agreement');
  const freeKg=sum(passing.map(row=>row.freeKg),'可分配量');
  if (passing.length&&freeKg===0) reasons.push('all-allocated');
  return {
    batch:entry.batch.id,
    zone:entry.batch.zone,
    pathway:entry.batch.pathway,
    acceptedKg:balance.acceptedKg,
    freeKg,
    available:!reasons.length?freeKg:0,
    certificates:balance.certificates.map(row=>({
      certificate:row.certificate.id,intensity:row.certificate.intensity,freeKg:row.freeKg
    })),
    lastReceipt:countedIntakes(entry).map(i=>i.day).sort(ordered).at(-1)??null,
    reasons
  };
}

export function allocationCandidates(state:State,user:Actor,id:string){
  const {demand}=present(state.demands,id);
  permissions(user,['planner','administrator','reviewer'],demand.station);
  const agreement=agreementFor(state,demand.agreement,demand.station,demand.month);
  const current=demandBalance(state,id);
  const monthClosed=[...state.statements.values()].some(s=>
    s.statement.station===demand.station&&s.statement.zone===agreement.zone&&s.statement.month===demand.month);
  const rows=[...state.batches.values()].filter(x=>x.batch.station===demand.station&&x.batch.month===demand.month)
    .map(entry=>eligibility(state,entry,agreement,{from:agreement.validFrom,to:agreement.validThrough}))
    .sort((a,b)=>Number(b.available>0)-Number(a.available>0)||ordered(a.batch,b.batch));
  const pool=sum(rows.map(row=>row.available),'所有可用供给');
  const maxCoverage=Math.min(pool,current.freeKg);
  return {
    demand:id,
    agreement:agreement.id,
    station:demand.station,
    zone:agreement.zone,
    month:demand.month,
    monthClosed,
    totalRequestedKg:demand.kg,
    ...current,
    availableKg:pool,
    maxCoverageKg:maxCoverage,
    estimatedCoverageCents:product(maxCoverage,agreement.centsPerKilogram,'本次可能占用金额'),
    rows
  };
}
