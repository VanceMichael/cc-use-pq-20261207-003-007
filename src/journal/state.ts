import {present,requireValue} from '../core/input.js';
import {intakeDayConsistent} from '../business/supply.js';
import type {Event,State} from '../business/model.js';

export function empty():State{
  return {
    stations:new Map(),
    zones:new Map(),
    agreements:new Map(),
    batches:new Map(),
    certificates:new Map(),
    demands:new Map(),
    allocations:new Map(),
    claims:new Map(),
    statements:new Map(),
    payments:new Map(),
    paymentAdjustments:new Map()
  };
}

export function replay(state:State,event:Event,actor:string){
  switch (event.type){
    case 'station-added': {
      state.stations.set(event.value.id,event.value);
      break;
    }
    case 'zone-added': {
      state.zones.set(event.value.id,event.value);
      break;
    }
    case 'agreement-added': {
      state.agreements.set(event.value.id,event.value);
      break;
    }
    case 'batch-instructed': {
      state.batches.set(event.value.id,{
        batch:event.value,
        intakes:[],
        certificates:[],
        releasedCertificates:[],
        sharedZones:[]
      });
      break;
    }
    case 'batch-shared': {
      present(state.batches,event.batch).sharedZones.push(event.zone);
      break;
    }
    case 'intake-recorded': {
      const entry=present(state.batches,event.value.batch);
      entry.intakes.push({
        intake:event.value,
        by:actor,
        consistent:intakeDayConsistent(state,entry.batch,event.value),
        confirmedBy:null
      });
      break;
    }
    case 'intake-day-confirmed': {
      const entry=present(state.batches,event.batch);
      const row=entry.intakes.find(item=>item.intake.id===event.intake);
      requireValue(row,'journal-event','日志包含不受支持的事件',500);
      row.confirmedBy=actor;
      break;
    }
    case 'certificate-filed': {
      state.certificates.set(event.value.id,{source:event.value,filedBy:actor,check:null});
      present(state.batches,event.value.batch).certificates.push(event.value.id);
      break;
    }
    case 'certificate-checked': {
      present(state.certificates,event.certificate).check=event.value;
      break;
    }
    case 'batch-released': {
      present(state.batches,event.batch).releasedCertificates.push(event.certificate);
      break;
    }
    case 'demand-placed': {
      state.demands.set(event.value.id,{demand:event.value,raisedBy:actor});
      break;
    }
    case 'allocation-reserved': {
      state.allocations.set(event.value.id,{
        allocation:event.value,
        by:actor,
        claim:null,
        releasedNote:null
      });
      break;
    }
    case 'allocation-released': {
      present(state.allocations,event.allocation).releasedNote=event.note;
      break;
    }
    case 'claim-issued': {
      const {value}=event;
      present(state.allocations,value.allocation).claim=value.id;
      state.claims.set(value.id,value);
      break;
    }
    case 'statement-issued': {
      state.statements.set(event.value.id,{statement:event.value,dispatch:null,receipts:new Map()});
      break;
    }
    case 'statement-dispatched': {
      present(state.statements,event.statement).dispatch={
        reference:event.reference,
        sentAt:event.at
      };
      break;
    }
    case 'statement-received': {
      const entry=present(state.statements,event.statement);
      const receipts=new Map(entry.receipts);
      receipts.set(event.customer,{code:event.code,receivedAt:event.at});
      entry.receipts=receipts;
      break;
    }
    case 'payment-recorded': {
      state.payments.set(event.value.id,event.value);
      break;
    }
    case 'payment-reversed': {
      state.paymentAdjustments.set(event.value.id,event.value);
      break;
    }
    default: {
      requireValue(false,'journal-event','日志包含不受支持的事件',500);
    }
  }
}
