import {scopeKey,type Scope,type RunEvent,type Command,type Effect,type ModelInput,type Response} from '@friday/protocol'
import {decide,evolve,initial} from '@friday/kernel'
export interface ModelPort{call(input:ModelInput,stream?:(chunk:string)=>void):Response}
export type Log={events:RunEvent[];receipts:Map<string,{payload:string;event:RunEvent}>;outbox:Effect|null}
export interface Store {read(key:string):Log;commit(key:string,next:Log):void;time():number}
export function replay(scope:Scope,events:RunEvent[]){
 return events.reduce((state,e,i)=>{
 if(e.version!==1||scopeKey(e.scope)!==scopeKey(scope)||e.seq!==i+1)throw Error('INVALID_LOG')
 return evolve(state,e.fact)
 },initial())
}
export function journal(db:Store,identity:Scope){
 const scope=structuredClone(identity)
 const key=scopeKey(scope)
 const history=()=>db.read(key).events
 function send(cause:string,c:Command,expected?:number){
 if(!cause.trim())throw Error('COMMAND_ID')
 const log=db.read(key)
 const payload=JSON.stringify(c)
 const receipt=log.receipts.get(cause)
 if(receipt){
 if(payload!==receipt.payload)throw Error('CONFLICT')
 return receipt.event
 }
 const revision=log.events.length
 if(expected!==undefined&&revision!==expected)throw Error('REVISION')
 const state=replay(scope,log.events)
 const fact=decide(state,c)
 const event:RunEvent={scope:structuredClone(scope),version:1,seq:revision+1,id:key+'#'+(revision+1),cause,time:db.time(),fact}
 log.events.push(event)
 log.receipts.set(cause,{payload,event})
 log.outbox=evolve(state,fact).pending
 db.commit(key,log)
 return event
 }
 return {history,send,state:()=>replay(scope,history()),effect:()=>db.read(key).outbox}
}
import type {Limits,Manifest,Action} from '@friday/protocol'
import type {Strategy,compileContext} from '@friday/harness'
export interface Ports{strategy:Strategy;context:typeof compileContext;model:ModelPort;allowed:(name:string)=>boolean;execute:(action:Action)=>string}
export function coordinator(log:ReturnType<typeof journal>,ports:Ports){
 function tick(){
 const p=log.effect()
 if(!p||log.state().status!=='running')return false
 if(p.kind==='tool'&&!ports.allowed(p.action.name)){
 log.send('block:'+p.id,{type:'blocked',reason:'revoked'})
 return false
 }
 const token=p.id+'/'+p.attempt
 log.send('claim:'+token,{type:'claim'})
 const s=log.state()
 const ref={id:p.id,attempt:p.attempt}
 if(p.kind==='tool'){
 const result=ports.execute(p.action)
 log.send('finish:'+token,{type:'observed',...ref,result})
 return true
 }
 let context
 try{context=ports.context(s,s.history.filter(h=>h.action.name.startsWith('skill.')).map(h=>h.result))}
 catch(e){log.send('failure:'+token,{type:'blocked',reason:(e as Error).message});return false}
 const response=ports.model.call({...context,id:p.id,maxOutput:s.reserved})
 log.send('finish:'+token,'error' in response?{type:'error',...ref,reason:response.error}:{type:'result',...ref,usage:response.usage,reply:ports.strategy(response.reply)})
 return true
 }
 function drain(){while(tick()){}return log.state()}

 function start(user:string,manifest:Manifest,limits:Limits){
 log.send('begin',{type:'start',user,manifest,limits})
 return log.state()
 }
 function control(command:Command){
 log.send('control:'+log.history().length,command)
 return drain()
 }
 return {start,drain,tick,events:log.history,replay:log.state,
 approve:(id:string,action:Action)=>control({type:'approve',id,action}),
 deny:(id:string,action:Action)=>control({type:'deny',id,action}),
 pause:()=>control({type:'pause'}),resume:()=>control({type:'resume'}),cancel:()=>control({type:'cancel'})}
}
