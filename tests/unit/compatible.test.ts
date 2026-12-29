import { expect,test,vi } from 'vitest'
import {openAICompatible,type CompatibleOptions} from '@friday/provider-compatible'
import type {ChatInput,ModelEvent} from '@friday/protocol'
const config={baseURL:'https://example.test/tenant/v1/',apiKey:'test-secret',model:'acme/chat',stream:false}
const input:ChatInput={id:'model-1',user:'hi',history:[],prompt:'compiled',tools:[],maxOutput:32,definitions:[]}
const signal=new AbortController().signal
async function collect(options:CompatibleOptions,data=input){
 const events:ModelEvent[]=[]
 for await(const e of openAICompatible(options).generate(data,{signal}))events.push(e)
 return events
}
const transport=(obj:unknown)=>vi.fn<typeof fetch>(async()=>Response.json(obj))
const json={choices:[{message:{content:'hi'},finish_reason:'stop'}],usage:{prompt_tokens:5,completion_tokens:2}}
test('use the supplied base path, model, bearer key and budget',async()=>{
 const http=transport(json)
 const events=await collect({...config,transport:http})
 expect(events).toEqual([{type:'text.delta',text:'hi'},{type:'usage',input:5,output:2},{type:'completed',reply:{kind:'text',text:'hi'},usage:2}])
 const [url,options]=http.mock.calls[0]!
 expect(url).toBe('https://example.test/tenant/v1/chat/completions')
 expect(options).toMatchObject({method:'POST',headers:{Authorization:'Bearer test-secret','Content-Type':'application/json'},redirect:'error'})
 expect(JSON.parse(String(options?.body))).toMatchObject({model:'acme/chat',stream:false,max_completion_tokens:32,messages:[{role:'user',content:'hi'}]})
 expect(String(options?.body)).not.toContain('test-secret')
 expect(JSON.stringify(openAICompatible(config))).not.toContain('test-secret')
})
test.each([{apiKey:' '},{model:''},{apiKey:'a\nb'},{baseURL:'broken'},{baseURL:'ftp://bad'},{baseURL:'http://remote.test'},{baseURL:'https://a:b@bad'},{baseURL:'https://bad?key=bad'},{baseURL:'https://bad#path'},{timeoutMs:0},{timeoutMs:Infinity}])('reject invalid config %j',change=>{
 expect(()=>openAICompatible({...config,...change})).toThrow('INVALID_CONFIG')
})
test('allow loopback, opt in to LAN, support legacy max_tokens and reserve missing usage',async()=>{
 for(const baseURL of ['http://localhost:8080/v1','http://127.0.0.1/v1/','http://[::1]:9090','http://remote.test/v1']){
 const http=transport({choices:json.choices})
 const events=await collect({...config,baseURL,transport:http,allowInsecureHTTP:baseURL.includes('remote'),tokenParameter:'max_tokens'})
 expect(events.at(-1)).toMatchObject({usage:32})
 expect(JSON.parse(String(http.mock.calls[0]![1]?.body)).max_tokens).toBe(32)
 }
})
test.each([[401,false],[403,false],[400,false],[408,true],[429,true],[503,true]] as const)('status %d propagates no raw response',async(status,retryable)=>{
 const events=await collect({...config,transport:async()=>new Response('test-secret',{status})})
 expect(events).toEqual([{type:'error',code:'http_'+status,retryable}])
})
test('normalize network errors without leaking exception details',async()=>{
 const events=await collect({...config,transport:async()=>{throw Error('test-secret')}})
 expect(events).toEqual([{type:'error',code:'transport_error',retryable:true}])
})
test('default transport is replaceable and cancellation is propagated',async()=>{
 const mock=transport(json)
 vi.stubGlobal('fetch',mock)
 try{expect((await collect(config)).at(-1)?.type).toBe('completed')}finally{vi.unstubAllGlobals()}
 for(const reason of ['TimeoutError','AbortError']){
 const controller=new AbortController()
 const port=openAICompatible({...config,transport:async()=>{controller.abort(new DOMException('',reason));throw Error('cancelled')}})
 const events=[];for await (const e of port.generate(input,{signal:controller.signal})) events.push(e)
 expect(events[0]).toMatchObject({code:reason==='TimeoutError'?'timeout':'cancelled'})
 }
})
test.each([{}, {choices:[]},{choices:[{message:{content:null},finish_reason:'stop'}]},{choices:[{message:{content:'part'},finish_reason:'length'}]}, {...json,usage:{completion_tokens:-1,prompt_tokens:0}}])('reject corrupt or truncated envelopes',async obj=>{
 expect(await collect({...config,transport:transport(obj)})).toEqual([{type:'error',code:'invalid_response',retryable:false}])
})
function sse(source:string){
 const bytes=new TextEncoder().encode(source)
 return new Response(new ReadableStream({start(c){
 for(const b of bytes)c.enqueue(Uint8Array.of(b))
 c.close()
 }}),{headers:{'content-type':'text/event-stream; charset=utf-8'}})
}
const line=(obj:unknown)=>'data: '+JSON.stringify(obj)+'\r\n\r\n'
const chunk=(delta:object,finish_reason:string|null=null)=>line({choices:[{delta,finish_reason}],usage:null})
const end='data: [DONE]\n\n'
test('SSE splits UTF-8, ignores comments, reports final empty-choice usage and settles once',async()=>{
 const payload=': hello\n\n'+chunk({role:'assistant'})+chunk({content:'你'})+chunk({content:'好'})+chunk({},'stop')+line({choices:[],usage:json.usage})+end
 const http=vi.fn<typeof fetch>(async()=>sse(payload))
 const events=await collect({...config,stream:true,transport:http})
 expect(events).toEqual([{type:'text.delta',text:'你'},{type:'text.delta',text:'好'},{type:'usage',input:5,output:2},{type:'completed',reply:{kind:'text',text:'你好'},usage:2}])
 expect(JSON.parse(String(http.mock.calls[0]?.[1]?.body))).toMatchObject({stream:true,stream_options:{include_usage:true}})
})
test('stream without usage charges the reserved amount',async()=>{
 const events=await collect({...config,stream:true,transport:async()=>sse(chunk({content:'hi'},'stop')+end)})
 expect(events.at(-1)).toMatchObject({usage:32})
})
test.each([chunk({content:'x'},'stop'),chunk({content:'x'})+end,'data: {\n\n',end,chunk({},'length')+end,chunk({content:'bad'},'stop')+chunk({content:'again'})+end,chunk({content:5},'stop')+end,line({error:{message:'secret'}})+end])('never commit incomplete or ambiguous SSE %i',async data=>{
 const events=await collect({...config,stream:true,transport:async()=>sse(data)})
 expect(events.at(-1)).toEqual({type:'error',code:'invalid_response',retryable:false})
})
test('empty HTTP body fails closed',async()=>{
 const events=await collect({...config,stream:true,transport:async()=>new Response(null,{headers:{'content-type':'text/event-stream'}})})
 expect(events.at(-1)).toMatchObject({type:'error',code:'invalid_response'})
})
