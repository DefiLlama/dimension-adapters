// Pool layout and fee rules: https://github.com/Lean-Client/lean-amm/tree/v2/LeanAmmV2
// Sale deployments and accounting: https://github.com/Lean-Client/lean-launch/blob/main/DEPLOY.md
import { base58Decode, base58Encode, solanaRpc } from "./solana";
import launchPrograms from "./leanLaunch.json";

const AMM = "E7t84KhzNoYonT5UmzYKPVvW3WJKazj2Q34A1fhiCDJs";
const SOL = "So11111111111111111111111111111111111111112";
const USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
const SPL = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
const EXT = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
const DEN = 1000000000n, MAX = (1n<<64n)-1n;
const min = (x:bigint,y:bigint) => x<y?x:y;
const ceil = (a:bigint,b:bigint) => (a+b-1n)/b;
const u = (d:Buffer,n:number) => d.readBigUInt64LE(n);
const key = (d:Buffer,n:number) => base58Encode(d.subarray(n,n+32));
const requireData = (condition:unknown) => { if (!condition) throw Error("Lean AMM: incomplete or mismatched finalized history"); };
function sqrt(n:bigint) {
  let x=n,y=(x+1n)/2n;
  while(y<x) { x=y; y=(x+n/x)/2n; }
  return x;
}

type Event = {time:number, slot:number, d:Buffer, credit:bigint[], out:bigint, sent?:bigint[], refund?:bigint[]};
type Results = { swaps: {mint:string, amount:bigint, feeMint:string, fee:bigint, protocol:bigint}[],
  launches:{mint:string, amount:bigint, fee:bigint}[] };
const bins=(x:bigint,y:bigint)=>!x||!y?16777215n:(x>y?x-y:y-x)*20000n/min(x,y);

export function split(rate:bigint, basis:bigint) {
  const cut=rate<5000000n?rate/2n:2500000n+(rate>10000000n?(rate-10000000n)/10n:0n);
  return {fee:ceil(basis*rate,DEN),protocol:ceil(basis*cut,DEN)};
}

// LeanAmmV2/Fees.lean and Program.lean. Use execution-time rates and integer rounding.
// Time decay refreshes the reference for the NEXT volatility update.
function rateAt(d:Buffer, point:bigint, volatility:bigint) {
  let base=u(d,288);
  if (d[14]) {
    requireData(point>=u(d,320) && d[14]<=2);
    let n=min(u(d,296),(point-u(d,320))/u(d,304));
    if (d[14]===1) base-=n*u(d,312);
    else {
      const scale=10n**18n;
      let f=scale,x=(10000n-u(d,312))*(scale/10000n);
      for (;n>0n;n>>=1n) {
        if (n&1n) f=f*x/scale;
        x=x*x/scale;
      }
      base=base*f/scale;
    }
  }
  const dynamic=d[15]?ceil(volatility**2n*BigInt(d.readUInt32LE(340)),100000000000n):0n;
  return min(base+dynamic,890000000n);
}

export function replay(d:Buffer,events:Event[],start:number,end:number): Results["swaps"] {
  const result: Results["swaps"]=[];
  const mints=[key(d,16),key(d,48)], proto=[0n,0n];
  let r=[0n,0n], v=[0n,0n], liq=0n, ref=0n, vol=0n, prev=0n, last=0n, created=false;
  const cap=BigInt(d.readUInt32LE(336));
  for (const e of events) {
    const b=e.d, tag=b[0], time=BigInt(e.time);
    if (tag===0) {
      requireData(!created && b.length>=96);
      created=true;
      r=[...e.credit]; v=[u(b,48),u(b,56)];
      const a=r[0]+v[0], q=r[1]+v[1];
      // fundPool permits two empty vaults when both effective reserves
      // (real + virtual) are positive and each fits in a u64.
      requireData(a>0n && a<=MAX && q>0n && q<=MAX);
      liq=a*q<=MAX?sqrt(a*q):sqrt(a)*sqrt(q);
      requireData(liq>=1000n); // Program.lean minLiquidity
      ref=q; last=time;
      continue;
    }
    requireData(created);
    if (tag===6) { requireData(b[1]<=1); proto[b[1]]=0n; continue; }
    if (tag===4 || tag===5 || tag===8) continue;
    if (tag===7) {
      // adjustSide pulls the requested increase but books only the
      // spendable credit. A decrease debits the full difference.
      r=r.map((old,i)=>{
        const target=u(b,1+8*i);
        requireData(e.sent?.[i]===(target>old ? target-old : 0n));
        return target>old ? old+e.credit[i] : target;
      });
      v=[u(b,17),u(b,25)];
      requireData(r.every((x,i)=>x+v[i]>0n && x+v[i]<=MAX));
      ref=r[1]+v[1]; vol=prev=0n;
      continue;
    }
    if (tag===1 || tag===2) {
      // Only addStep needs a nonzero real reserve for share pricing.
      if (tag===1) requireData(liq>0n && (r[0]>0n || r[1]>0n));
      const share=(i:number)=>r[i]?e.credit[i]*liq/r[i]:MAX;
      const change=tag===1?min(share(0),share(1)):-u(b,1);
      const next=liq+change;
      r=r.map((x,i)=>{
        const delta=change>0n ? ceil(x*change,liq) : x*change/liq;
        if (tag===1) requireData(change>0n && e.credit[i]-delta===e.refund?.[i]);
        return x+delta;
      });
      v=v.map(x=>x*next/liq);
      ref=ref*next/liq; liq=next;
      continue;
    }
    requireData(tag===3 && b[1]<=1 && d[11]<=2);
    const i=b[1], j=1-i, inputFee=d[11]!==0 && i===1;
    const old=r[1]+v[1], elapsed=time>last?time-last:0n;
    if (d[15] && elapsed>=BigInt(d.readUInt16LE(330))) {
      ref=old;
      prev=elapsed<BigInt(d.readUInt16LE(332))?vol*BigInt(d.readUInt16LE(334))/10000n:0n;
    }
    const rate=rateAt(d,d[13]?time:BigInt(e.slot),vol);
    const paid=e.credit[i], net=paid-(inputFee?ceil(paid*rate,DEN):0n);
    const gross=net*(r[j]+v[j])/(r[i]+v[i]+net);
    const {fee,protocol}=split(rate,inputFee?paid:gross);
    const side=inputFee?i:j, compound=(fee-protocol)*BigInt(d.readUInt16LE(328))/10000n;
    requireData(net>0n && gross-(inputFee?0n:fee)===e.out && gross<r[j]);
    r[i]+=net; r[j]-=gross; r[side]+=compound; proto[side]+=protocol;
    if (d[15]) {
      const y=r[1]+v[1];
      vol=min(cap,prev+min(cap,bins(y,ref))*10000n);
      if (bins(y,old)>0n) last=time;
    }
    if (e.time>=start && e.time<end)
      result.push({mint:mints[i],amount:u(b,2),feeMint:mints[side],fee,protocol});
  }
  requireData(created && liq===u(d,208) && [0,1].every(i=>r[i]===u(d,176+8*i) &&
    v[i]===u(d,192+8*i) && proto[i]===u(d,272+8*i)));
  if (d[15]) requireData(vol===u(d,352) && ref===u(d,368) && prev===u(d,360) && last===u(d,344));
  return result;
}

type Instruction={program:string,keys:string[],indices:number[],depth:number,raw:string};
function eventsOf(tx:any,pool:string,account:Buffer) {
  const m=tx.transaction.message, meta=tx.meta, lookup=meta.loadedAddresses;
  const ids=[...m.accountKeys,...(lookup?.writable||[]),...(lookup?.readonly||[])];
  const group=new Map<number,any[]>(meta.innerInstructions.map((g:any)=>[g.index,g.instructions]));
  const all:Instruction[]=[];
  m.instructions.forEach((root:any,index:number)=>{
    for (const ix of [root,...(group.get(index)||[])]) {
      all.push({program:ids[ix.programIdIndex],keys:ix.accounts.map((k:number)=>ids[k]),
        indices:ix.accounts,depth:ix===root?1:ix.stackHeight,raw:ix.data});
    }
  });
  const events:Event[]=[];
  const vaults=[key(account,80),key(account,112)];
  const mints=[key(account,16),key(account,48)];
  for (const [idx,ix] of all.entries()) {
    if (ix.program!==AMM) continue;
    const d=Buffer.from(base58Decode(ix.raw)), tag=d[0];
    if (ix.keys[tag===6?0:1]!==pool) continue;
    const e:Event={time:tx.blockTime,slot:tx.slot,d,credit:[0n,0n],out:0n};
    events.push(e);
    if (![0,1,3,7].includes(tag)) continue;
    requireData(ix.depth>=1);
    const incoming=[0n,0n], refunds=[0n,0n];
    e.sent=incoming;
    e.refund=refunds;
    let end=idx+1;
    while (end<all.length && all[end].depth>ix.depth) end++;
    const children=all.slice(idx+1,end);
    // AddLiquidity may return excess directly to the original depositor.
    // Match only the same instruction's direct payout, never another CPI.
    const returned=new Set<Instruction>();
    if (tag===1) for (const a of children) {
      if (a.depth!==ix.depth+1 || ![SPL,EXT].includes(a.program)) continue;
      const i=vaults.indexOf(a.keys[0]);
      if (i<0) continue;
      const data=Buffer.from(base58Decode(a.raw));
      requireData(data[0]===12 && a.keys[1]===mints[i] && a.keys[2]===ix.keys[9+i] &&
        a.keys[0]===ix.keys[7+i] && a.program===ix.keys[11+i] && !refunds[i]);
      refunds[i]=u(data,1);
      returned.add(a);
    }
    for (const child of children) {
      if (child.depth!==ix.depth+1 || ![SPL,EXT].includes(child.program)) continue;
      const data=Buffer.from(base58Decode(child.raw));
      if (data[0]!==12) continue;
      const [src,mint,dst]=child.keys, i=vaults.indexOf(dst);
      if (i>=0) {
        const gross=u(data,1);
        requireData(mint===mints[i] && !incoming[i]);
        incoming[i]=gross;
        if (child.program===SPL || !(account.readUInt32LE(376+4*i)&2)) e.credit[i]=gross;
        else {
          // A transfer-tax mint must use measured historical credits. Reject
          // ambiguous deltas. A refund debits its gross amount from the
          // vault even if the recipient pays a second transfer tax.
          requireData(!all.some(a=>a!==child && !returned.has(a) && [SPL,EXT].includes(a.program) && a.keys.includes(dst) &&
            [3,12,26].includes(base58Decode(a.raw)[0])));
          const balance=(rows:any[])=>rows.find(x=>x.accountIndex===child.indices[2] && x.mint===mint)?.uiTokenAmount?.amount;
          const pre=balance(meta.preTokenBalances), post=balance(meta.postTokenBalances);
          requireData(post!=null && (pre!=null || tag===0));
          e.credit[i]=BigInt(post)-BigInt(pre??0)+refunds[i];
          requireData(e.credit[i]>=0n && e.credit[i]<=gross);
        }
      }
      if (tag===3 && vaults.includes(src)) {
        requireData(src===vaults[1-d[1]] && mint===mints[1-d[1]] && !e.out);
        e.out=u(data,1);
      }
    }
    if(tag===3) requireData(incoming[d[1]]===u(d,2) && e.out>0n);
    else if (tag!==7) requireData(incoming[0]===u(d,tag===0?64:1) && incoming[1]===u(d,tag===0?72:9));
  }
  return events;
}

const rpc=async(method:string,params:any[])=>{
  const answer=await solanaRpc(method,params);
  const result=answer?.result??answer;
  requireData(result!=null && !result.error);
  return result;
};
const txCache=new Map<string,any>();
async function transaction(s:any) {
  if (!txCache.has(s.signature)) {
    const t=await rpc("getTransaction",[s.signature,{encoding:"json",commitment:"finalized",maxSupportedTransactionVersion:1}]);
    requireData(t.meta?.err===null && t.slot===s.slot && t.blockTime>0 &&
      t.transaction.signatures[0]===s.signature && Array.isArray(t.meta.innerInstructions));
    // Retain only the public transaction fields used for attribution.
    delete t.meta.logMessages;
    delete t.meta.rewards;
    if (txCache.size>=1500) txCache.delete(txCache.keys().next().value!);
    txCache.set(s.signature,t);
  }
  return txCache.get(s.signature);
}
async function history(pool:string,bank:number,account:Buffer) {
  const rows:any[]=[];
  const seen=new Set<string>();
  let before:string|undefined;
  for (;;) {
    const page=await rpc("getSignaturesForAddress",[pool,{limit:1000,before,commitment:"finalized",minContextSlot:bank}]);
    requireData(Array.isArray(page));
    for (const row of page) {
      if (row.err!==null || row.slot>bank) continue;
      requireData(!seen.has(row.signature));
      seen.add(row.signature);
      rows.push(row);
    }
    if(page.length<1000) break;
    before=page[page.length-1].signature;
  }
  rows.reverse();
  // RPC address pagination is not a transaction-order guarantee within a slot.
  for (let i=0;i<rows.length;) {
    let j=i+1;
    while(j<rows.length && rows[j].slot===rows[i].slot) j++;
    if (j>i+1) {
      const {signatures}=await rpc("getBlock",[rows[i].slot,{commitment:"finalized",transactionDetails:"signatures",
        rewards:false,maxSupportedTransactionVersion:1}]);
      const rank=(r:any)=>signatures.indexOf(r.signature);
      const block=rows.slice(i,j);
      requireData(block.every(r=>rank(r)>=0));
      rows.splice(i,block.length,...block.sort((a,b)=>rank(a)-rank(b)));
    }
    i=j;
  }
  // Refill four read slots independently and replay in finalized order.
  const batches:Event[][]=new Array(rows.length);
  let next=0;
  async function drain() {
    while(next<rows.length) {
      const i=next++;
      batches[i]=eventsOf(await transaction(rows[i]),pool,account);
    }
  }
  await Promise.all(Array.from({length:Math.min(rows.length,4)},drain));
  return batches.flat();
}

async function scan(program:string,dataSize:number,bytes:string,minContextSlot?:number) {
  const rows=await rpc("getProgramAccounts",[program,{commitment:"finalized",encoding:"base64",withContext:true,minContextSlot,
    filters:[{dataSize},{memcmp:{offset:0,bytes}}]}]);
  requireData(rows.context?.slot>0 && Array.isArray(rows.value));
  return rows;
}
export async function metrics(start:number,end:number) {
  const out:Results={swaps:[],launches:[]};
  const pools=await scan(AMM,1024,"DkvLjahoKds");
  const cut=await rpc("getBlockTime",[pools.context.slot]);
  requireData(Number.isSafeInteger(cut) && cut>=end && end>start);
  for(const {pubkey,account} of pools.value) {
    const d=Buffer.from(account.data[0],"base64");
    requireData(d.length===1024 && d.toString("ascii",0,8)==="LEANAMM2" && account.owner===AMM);
    const events=await history(pubkey,pools.context.slot,d);
    out.swaps.push(...replay(d,events,start,end));
  }
  // These programs retain finalization time and the accepted amount in the
  // launch account. Claims and refunds do not change either field.
  for(const program of launchPrograms) {
    const sales=await scan(program,744,"DmBj7UCX2BA",pools.context.slot);
    for(const {account} of sales.value) {
      const d=Buffer.from(account.data[0],"base64");
      requireData(account.owner===program && d.length===744 && d.toString("ascii",0,8)==="LLAUNCH1" && d[9]<=1);
      if(d[11]!==2 || u(d,280)<BigInt(start) || u(d,280)>=BigInt(end)) continue;
      const amount=u(d,272);
      requireData(amount>0n && amount<=u(d,256) && amount<=u(d,216));
      out.launches.push({mint:d[9]?USDC:SOL,amount,fee:amount/20n});
    }
  }
  return out;
}
