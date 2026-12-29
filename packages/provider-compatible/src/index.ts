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

type Message={content?:string|null}
type Choice={delta?:Message;message?:Message;finish_reason:string|null}
type Frame={choices:Choice[];usage?:{prompt_tokens:number;completion_tokens:number}}

async function* frames(response:Response):AsyncGenerator<Frame>{
 if(!response.headers.get('content-type')?.includes('text/event-stream')){
 yield await response.json() as Frame
 return
 }
 if(!response.body)throw Error()
 // Decode bytes before splitting records. A network read can end inside a UTF-8 character.
 const reader=response.body.getReader()
 const decoder=new TextDecoder('utf-8',{fatal:true})
 let buffer=''
 try{
 for(;;){
 const {done,value}=await reader.read()
 if(done)throw Error()
 buffer+=decoder.decode(value,{stream:true})
 const blocks=buffer.split(/\r?\n\r?\n/)
 buffer=blocks.pop()!
 for(const block of blocks){
 const data=block.split(/\r?\n/).filter(s=>s.startsWith('data:')).map(s=>s.slice(5).trimStart()).join('\n')
 if(!data)continue
 if(data.trim()==='[DONE]')return
 yield JSON.parse(data) as Frame
 }
 }
 }finally{await reader.cancel()}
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
 body:JSON.stringify({model,stream,...(stream?{stream_options:{include_usage:true}}:{}),[tokenParameter]:input.maxOutput,messages:[{role:'user',content:input.user}]})})
 received=true
 if(!response.ok){
 const status=response.status
 yield fault('http_'+status,status===408||status===429||status>=500)
 return
 }
 let text='',finish:string|null=null
 let output=input.maxOutput,promptTokens:number|undefined
 for await(const frame of frames(response)){
 const {choices,usage}=frame
 if(usage){
 if(!validTokens(usage.completion_tokens)||!validTokens(usage.prompt_tokens))throw Error()
 output=usage.completion_tokens
 promptTokens=usage.prompt_tokens
 }
 if(choices.length===0&&usage)continue
 if(choices.length!==1||finish)throw Error()
 const choice=choices[0]!
 if(choice.finish_reason&&choice.finish_reason!=='stop')throw Error()
 const message=choice.delta??choice.message!
 const part=message.content
 if(part!=null){
 if(typeof part!=='string')throw Error()
 text+=part
 yield {type:'text.delta',text:part}
 }
 finish=choice.finish_reason
 }
 if(finish!=='stop'||!text)throw Error()
 if(promptTokens!==undefined)yield {type:'usage',input:promptTokens,output}
 yield {type:'completed',reply:{kind:'text',text},usage:output}
 }catch{
 if(deadline.aborted)yield fault(deadline.reason?.name==='TimeoutError'?'timeout':'cancelled')
 else yield received?fault('invalid_response'):fault('transport_error',true)
 }
 }
 return {generate}
}
