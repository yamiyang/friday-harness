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
import {MemoryStore,Registry} from '@friday/memory'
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
import {boot,compileContext,resolveManifest,type Plugin} from '@friday/harness'
export type Options={plugins?:Plugin[];registry?:Registry;mcp?:Record<string,string>;model:ReturnType<typeof scriptedModel>;grants?:string[];files?:Record<string,string>;env?:Record<string,string>;limits?:Partial<Limits>}
export function createTestFriday({model,grants=[],files={},env={},limits={},plugins=[],registry=new Registry(),mcp={}}:Options){
 const db=new MemoryStore()
 const scope={tenant:'local',workspace:'project',principal:'user',session:'thread',run:'run'}
 const active=new Set(grants)
 const allowed=(name:string)=>active.has(name.replace(/^(skill\.[^.]+)\.ref$/,'$1'))
 const hands=new MockHands(files,env)
 const pluginSet=boot(plugins)
 const services=pluginSet.services
 const log=journal(db,scope)
 function execute(a:Action){
 if(a.name.startsWith('mcp.'))return Object.hasOwn(mcp,a.name)?mcp[a.name]!:'MCP_UNAVAILABLE'
 for(const r of registry.pin(scope,log.state().manifest)){
 if(r.kind==='skill'){
 if(a.name===r.key)return r.skill.body
 if(a.name===r.key+'.ref')return Object.hasOwn(r.refs,a.args.path!)?r.refs[a.args.path!]!:'NOT_FOUND'
 }
 }
 return hands.execute(a)
 }
 const runtime=coordinator(log,{model,allowed,execute,
 strategy:services.find(x=>x.strategy)?.strategy??(reply=>reply),
 context:services.find(x=>x.context)?.context??compileContext})
 function start(user:string){
 const versions=Object.fromEntries(plugins.map(p=>['plugin:'+p.name,p.version]))
 const manifest=resolveManifest(registry.list(scope),[...builtins,...pluginSet.tools],[...active],versions)
 return runtime.start(user,manifest,{steps:20,reserve:128,tokens:4096,retries:1,context:4096,...limits})
 }
 return {...runtime,db,model,hands,dispose:pluginSet.dispose,revoke:(name:string)=>active.delete(name),start,run(user:string){start(user);return runtime.drain()}}
}
