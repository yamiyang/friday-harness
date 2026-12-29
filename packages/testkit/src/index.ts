import {isDeepStrictEqual} from 'node:util'
import type {ModelInput,Response} from '@friday/protocol'
export class VirtualClock {
 now=0
 advance(ms:number){if(!Number.isSafeInteger(ms)||ms<0)throw Error('TIME');this.now+=ms}
}
export type Frame={expect?:Partial<ModelInput>;delay?:number;usage?:number}&({tool:Action}|{chunks:string[]}|{error:'timeout'|'rate_limit'|'interrupted'})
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
 if('tool' in frame)return {reply:{kind:'tool',action:frame.tool},usage:frame.usage??1}
 for(const chunk of frame.chunks)stream?.(chunk)
 return {reply:{kind:'text',text:frame.chunks.join('')},usage:frame.usage??1}
 }
 return {call,calls,assertConsumed(){if(queue.length)throw Error('UNUSED')}}
}
import {MemoryStore} from '@friday/memory'
import {journal,coordinator} from '@friday/runtime'
import type {Action,Tool,Limits} from '@friday/protocol'
const builtins:Tool[]=[
 {name:'fs.write',fields:['path','content'],approval:true,write:true},
 {name:'fs.read',fields:['path'],approval:false,write:false},
 {name:'env.read',fields:['key'],approval:false,write:false},
 {name:'test.run',fields:[],approval:false,write:false}
]
export class MockHands{
 readonly calls:Action[]=[]
 private files:Map<string,string>
 private env:Map<string,string>
 revision=0
 constructor(files:Record<string,string>,env:Record<string,string>){
 this.files=new Map(Object.entries(files))
 this.env=new Map(Object.entries(env))
 }
 execute(action:Action){
 this.calls.push(structuredClone(action))
 const {name,args}=action
 if(name==='test.run')return 'passed'
 if(name==='env.read')return this.env.get(args.key!)??'NOT_FOUND'
 if(name!=='fs.read'&&name!=='fs.write')return 'UNKNOWN_TOOL'
 const path=args.path!
 if(path.includes('\\')||path.split('/').some(x=>['','..','.'].includes(x)))return 'INVALID_PATH'
 if(name==='fs.read')return this.files.get(path)??'NOT_FOUND'
 this.files.set(path,args.content!)
 return 'written:'+ ++this.revision
 }
}
export type Options={model:ReturnType<typeof scriptedModel>;grants?:string[];files?:Record<string,string>;env?:Record<string,string>;limits?:Partial<Limits>}
export function createTestFriday({model,grants=[],files={},env={},limits={}}:Options){
 const db=new MemoryStore()
 const scope={tenant:'local',workspace:'project',principal:'user',session:'thread',run:'run'}
 const active=new Set(grants)
 const allowed=(name:string)=>active.has(name)
 const hands=new MockHands(files,env)
 const runtime=coordinator(journal(db,scope),{model,allowed,execute:a=>hands.execute(a)})
 const start=(user:string)=>runtime.start(user,{digest:'local',versions:{},tools:builtins.filter(t=>allowed(t.name)),skills:[]},{steps:20,reserve:128,tokens:4096,retries:1,context:4096,...limits})
 return {...runtime,db,model,hands,revoke:(name:string)=>active.delete(name),start,run(user:string){start(user);return runtime.drain()}}
}
