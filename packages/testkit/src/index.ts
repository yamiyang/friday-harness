import {isDeepStrictEqual} from 'node:util'
import type {ModelInput,Response} from '@friday/protocol'
export class VirtualClock {
 now=0
 advance(ms:number){if(!Number.isSafeInteger(ms)||ms<0)throw Error('TIME');this.now+=ms}
}
export type Frame={expect?:Partial<ModelInput>;delay?:number;usage?:number}&({chunks:string[]}|{error:'timeout'|'rate_limit'|'interrupted'})
export function scriptedModel(frames:Frame[],clock=new VirtualClock()){
 const queue=structuredClone(frames)
 const calls:ModelInput[]=[]
 function call(input:ModelInput,stream?:(x:string)=>void):Response{
 const frame=queue.shift()
 if(!frame)throw Error('EXHAUSTED')
 for(const [k,v] of Object.entries(frame.expect??{}))
 if(!isDeepStrictEqual(input[k as keyof ModelInput],v))throw Error('MISMATCH '+k)
 calls.push(structuredClone(input))
 clock.advance(frame.delay??0)
 if('error' in frame)return {error:frame.error}
 for(const chunk of frame.chunks)stream?.(chunk)
 return {reply:{kind:'text',text:frame.chunks.join('')},usage:frame.usage??1}
 }
 return {call,calls,assertConsumed(){if(queue.length)throw Error('UNUSED')}}
}
import {MemoryStore} from '@friday/memory'
import {journal,coordinator} from '@friday/runtime'
export function createTestFriday({model}:{model:ReturnType<typeof scriptedModel>}){
 const db=new MemoryStore()
 const scope={tenant:'local',workspace:'project',principal:'user',session:'thread',run:'run'}
 const runtime=coordinator(journal(db,scope),{model})
 return {...runtime,db,model,run:(user:string)=>runtime.run(user,{digest:'local',versions:{},tools:[],skills:[]},{steps:20,reserve:128,tokens:4096,retries:1,context:4096})}
}
