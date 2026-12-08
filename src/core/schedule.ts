import {Fault,isoTime,pattern,requireValue} from './input.js';

const formatters=new Map<string,Intl.DateTimeFormat>();

function formatter(zone:string){
  const cached=formatters.get(zone);
  if (cached) return cached;
  let created:Intl.DateTimeFormat;
  try {
    created=new Intl.DateTimeFormat('en-US',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'});
  } catch {
    throw new Fault('timezone','不支持的约定时区：'+zone);
  }
  formatters.set(zone,created);
  return created;
}

export function timezone(raw:unknown){
  const value=pattern(raw,/^[A-Za-z0-9][A-Za-z0-9_+\-/]{0,63}$/,'约定时区');
  formatter(value);
  return value;
}

export function businessDay(instant:string,zone:string){
  isoTime(instant);
  const parts=formatter(zone).formatToParts(new Date(instant));
  const take=(type:string)=>{
    const found=parts.find(part=>part.type===type)?.value;
    requireValue(found,'timezone','无法换算约定时区：'+zone,500);
    return found;
  };
  return take('year')+'-'+take('month')+'-'+take('day');
}

export function businessMonth(instant:string,zone:string){
  return businessDay(instant,zone).slice(0,7);
}
