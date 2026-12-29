import type {ChatInput,ModelProvider,ModelEvent} from '@friday/protocol'

export interface CompatibleOptions{
 baseURL:string
 apiKey:string
 model:string
 timeoutMs?:number
 stream?:boolean
 tokenParameter?:'max_tokens'|'max_completion_tokens'
 allowInsecureHTTP?:boolean
 transport?:typeof fetch
}

function endpoint({baseURL,apiKey,model,allowInsecureHTTP}:CompatibleOptions){
 let url:URL
 try{url=new URL(baseURL)}catch{throw Error('INVALID_CONFIG')}
 const loopback=['localhost','127.0.0.1','[::1]'].includes(url.hostname)
 if(url.protocol!=='https:'&&!(url.protocol==='http:'&&(loopback||allowInsecureHTTP)))throw Error('INVALID_CONFIG')
 if(url.username||url.password||url.search||url.hash||!model?.trim()||!apiKey?.trim()||/[\r\n]/.test(apiKey))throw Error('INVALID_CONFIG')
 return url.href.replace(/\/+$/,'')+'/chat/completions'
}

function validTokens(n:number){return Number.isSafeInteger(n)&&n>=0}
function fault(code:string,retryable=false):ModelEvent{return {type:'error',code,retryable}}
export function openAICompatible(options:CompatibleOptions):ModelProvider{
 const url=endpoint(options)
 const {apiKey,model,transport=fetch,stream=false,tokenParameter='max_completion_tokens',timeoutMs=60000}=options
 if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>2147483647)throw Error('INVALID_CONFIG')
 async function* generate(input:ChatInput,{signal}:{signal:AbortSignal}):AsyncGenerator<ModelEvent>{
 const deadline=AbortSignal.any([signal,AbortSignal.timeout(timeoutMs)])
 let received=false
 try{
 deadline.throwIfAborted()
 const response=await transport(url,{
 method:'POST',redirect:'error',signal:deadline,
 headers:{Authorization:'Bearer '+apiKey,'Content-Type':'application/json'},
 body:JSON.stringify({model,stream,[tokenParameter]:input.maxOutput,messages:[{role:'user',content:input.user}]})})
 received=true
 if(!response.ok){
 const status=response.status
 yield fault('http_'+status,status===408||status===429||status>=500)
 return
 }
 const value=await response.json() as {choices:{message:{content:string};finish_reason:string}[];usage?:{prompt_tokens:number;completion_tokens:number}}
 const {choices,usage}=value
 if(choices.length!==1||choices[0]!.finish_reason!=='stop'||typeof choices[0]!.message.content!=='string')throw Error()
 if(usage&&(!validTokens(usage.completion_tokens)||!validTokens(usage.prompt_tokens)))throw Error()
 const text=choices[0]!.message.content
 yield {type:'text.delta',text}
 if(usage)yield {type:'usage',input:usage.prompt_tokens,output:usage.completion_tokens}
 yield {type:'completed',reply:{kind:'text',text},usage:usage?.completion_tokens??input.maxOutput}
 }catch{
 if(deadline.aborted)yield fault(deadline.reason?.name==='TimeoutError'?'timeout':'cancelled')
 else yield received?fault('invalid_response'):fault('transport_error',true)
 }
 }
 return {generate}
}
