const MODEL = "openrouter/free";
const MAX_TEXT_CHARS = 900000;
const cors = {"Access-Control-Allow-Origin":"*","Access-Control-Allow-Methods":"POST, OPTIONS, GET","Access-Control-Allow-Headers":"Content-Type"};
const reply = (data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8",...cors}});
export default {async fetch(request,env){
 const url=new URL(request.url);
 if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors});
 if(request.method==="GET"&&url.pathname==="/health")return reply({ok:true,model:MODEL,provider:"OpenRouter"});
 if(request.method==="GET"&&url.pathname==="/test-openrouter"){
  if(!env.OPENROUTER_API_KEY)return reply({error:"Missing OPENROUTER_API_KEY"},500);
  const r=await fetch("https://openrouter.ai/api/v1/auth/key",{headers:{Authorization:"Bearer "+env.OPENROUTER_API_KEY}});
  const d=await r.json().catch(()=>({}));
  return reply({authenticated:r.ok,openrouterStatus:r.status,message:r.ok?"OpenRouter API key is valid!":(d?.error?.message||"Authentication failed")});
 }
 if(request.method==="GET"&&url.pathname==="/test-model"){
  if(!env.OPENROUTER_API_KEY)return reply({error:"Missing OPENROUTER_API_KEY"},500);
  const r=await fetch("https://openrouter.ai/api/v1/chat/completions",{method:"POST",headers:{Authorization:"Bearer "+env.OPENROUTER_API_KEY,"Content-Type":"application/json","HTTP-Referer":"https://nyhere.github.io/mytest-ai-learning/","X-Title":"MyTest AI Learning"},body:JSON.stringify({model:MODEL,messages:[{role:"user",content:"Reply with exactly: MyTest works!"}],max_tokens:30})});
  return reply({model:MODEL,status:r.status,success:r.ok,response:(await r.text()).slice(0,3000)});
 }
 if(request.method!=="POST"||url.pathname!=="/generate-questions")return reply({error:"Not found"},404);
 if(!env.OPENROUTER_API_KEY)return reply({error:"Missing OPENROUTER_API_KEY Worker secret."},500);
 try{
  const body=await request.json();
  const {fileName="PDF",extractedText,subject="",count=10,questionType="mixed",difficulty="mixed",language="same"}=body;
  if(typeof extractedText!=="string"||!extractedText.trim())return reply({error:"No selectable text was extracted. Scanned PDFs need OCR."},400);
  if(!Number.isInteger(count)||count<1||count>30)return reply({error:"Question count must be 1–30."},400);
  const text=extractedText.slice(0,MAX_TEXT_CHARS);
  const kind=questionType==="mcq"?"Generate multiple-choice questions only.":questionType==="short"?"Generate short-answer questions only.":"Generate a mixture of multiple-choice and short-answer questions.";
  const lang=language==="vi"?"Write all questions in Vietnamese.":language==="en"?"Write all questions in English.":"Use the same language as the source document.";
  const prompt=[
   "ROLE: You are a question-bank generator for a student revision app, NOT a chatbot answering a student's question.",
   "TASK: Read the source document and CREATE exactly "+count+" standalone study questions. "+kind+" "+lang,
   "CRITICAL RULES:",
   "1. Do NOT answer the source document, do NOT explain the lesson as prose, and do NOT respond conversationally.",
   "2. Every questions[i].text must be a QUESTION only. Never put its answer, solution, or explanation inside the question text.",
   "3. For each multiple-choice question, provide exactly four plausible options and store the correct option letter (A, B, C, or D) ONLY in the separate answer field.",
   "4. For each short-answer question, put the concise reference answer ONLY in the answer field.",
   "5. Put explanations ONLY in explanation. Keep answers hidden from the question text.",
   "6. Use facts from the source only. Do not invent information. Avoid duplicate questions.",
   "7. Return one valid JSON object and absolutely no Markdown, introduction, conclusion, or text outside JSON.",
   "8. JSON schema: {subject:string, questions:[{text:string,type:'mcq'|'short',options?:[string,string,string,string],answer:string,explanation:string,source:string,difficulty:string}]}",
   "File: "+fileName+". Subject: "+(subject||"infer from document")+". Difficulty: "+difficulty+".",
   "Return exactly "+count+" question objects."
  ].join("\n");
  const startedAt=Date.now();let upstream;
  try{
   upstream=await fetch("https://openrouter.ai/api/v1/chat/completions",{method:"POST",headers:{Authorization:"Bearer "+env.OPENROUTER_API_KEY,"Content-Type":"application/json","HTTP-Referer":"https://nyhere.github.io/mytest-ai-learning/","X-Title":"MyTest AI Learning"},body:JSON.stringify({model:MODEL,messages:[{role:"user",content:prompt+"\n\nSOURCE DOCUMENT TEXT:\n"+text}],temperature:0.2,max_tokens:8192}),signal:AbortSignal.timeout(300000)});
  }catch(e){
   if(e?.name==="TimeoutError"||e?.name==="AbortError")return reply({error:"AI request timed out after 5 minutes. Please try again.",timeoutSeconds:300,elapsedMs:Date.now()-startedAt},504);
   throw e;
  }
  const raw=await upstream.json().catch(()=>({})),elapsedMs=Date.now()-startedAt;
  if(!upstream.ok)return reply({error:raw?.error?.message||("OpenRouter API error "+upstream.status),details:raw?.error||raw,elapsedMs},upstream.status);
  let output=raw?.choices?.[0]?.message?.content||"";
  output=output.replace(/^\s*```(?:json)?\s*/i,"").replace(/\s*```\s*$/,"").trim();
  const a=output.indexOf("{"),b=output.lastIndexOf("}");if(a>=0&&b>a)output=output.slice(a,b+1);
  let result;try{result=JSON.parse(output)}catch{return reply({error:"The model did not return valid question-bank JSON. Try fewer questions.",raw:output.slice(0,1200),elapsedMs},502)}
  const questions=(result.questions||[]).filter(q=>q&&typeof q.text==="string"&&q.text.trim()&&typeof q.answer==="string"&&(q.type==="short"||(q.type==="mcq"&&Array.isArray(q.options)&&q.options.length===4&&/^[ABCD]$/.test(q.answer))));
  if(!questions.length)return reply({error:"The model returned no valid questions. Please try again.",elapsedMs},502);
  return reply({subject:result.subject||subject||fileName,questions,model:MODEL,elapsedMs});
 }catch(e){return reply({error:e?.message||"Unexpected Worker error."},500)}
}};
