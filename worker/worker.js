const MODEL = "gemini-3.8-flash";
const MAX_BYTES = 12 * 1024 * 1024;
const cors = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "POST, OPTIONS, GET", "Access-Control-Allow-Headers": "Content-Type" };
const reply = (data, status=200) => new Response(JSON.stringify(data), {status,headers:{"Content-Type":"application/json; charset=utf-8",...cors}});
export default { async fetch(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null,{status:204,headers:cors});
  if (request.method==="GET" && url.pathname==="/health") return reply({ok:true,model:MODEL});
  if (request.method!=="POST" || url.pathname!=="/generate-questions") return reply({error:"Not found"},404);
  if (!env.GEMINI_API_KEY) return reply({error:"Missing GEMINI_API_KEY Worker secret."},500);
  try {
    const body=await request.json();
    const {fileName,mimeType,fileBase64,subject="",count=10,questionType="mixed",difficulty="mixed",language="same"}=body;
    if(mimeType!=="application/pdf"||typeof fileBase64!=="string") return reply({error:"Upload a PDF file."},400);
    if(fileBase64.length*0.75>MAX_BYTES) return reply({error:"PDF exceeds the 12 MB limit. Split it into smaller files."},413);
    if(!Number.isInteger(count)||count<1||count>30) return reply({error:"Question count must be 1–30."},400);
    const kind=questionType==="mcq"?"Create MCQs only.":questionType==="short"?"Create short-answer questions only.":"Create a mix of MCQs and short-answer questions.";
    const lang=language==="vi"?"Write in Vietnamese.":language==="en"?"Write in English.":"Use the same language as the PDF.";
    const prompt="You are an expert teacher. Read the attached PDF carefully, including scanned pages, charts, tables and diagrams. Create exactly "+count+" questions. Subject: "+(subject||"infer from PDF")+". Difficulty: "+difficulty+". "+kind+" "+lang+" Rules: use only supported facts from the PDF; do not invent facts; each MCQ has exactly 4 options and one correct answer with answer A/B/C/D; short answer must include a concise reference answer; include a brief explanation; cite the page in source such as Page 3; avoid duplicates and ambiguous questions; omit content that is unreadable. Return only JSON.";
    const schema={type:"OBJECT",properties:{subject:{type:"STRING"},questions:{type:"ARRAY",items:{type:"OBJECT",properties:{text:{type:"STRING"},type:{type:"STRING",enum:["mcq","short"]},options:{type:"ARRAY",items:{type:"STRING"}},answer:{type:"STRING"},explanation:{type:"STRING"},subject:{type:"STRING"},source:{type:"STRING"},difficulty:{type:"STRING"}},required:["text","type","answer","explanation","subject","source"]}}},required:["subject","questions"]};
    const api="https://generativelanguage.googleapis.com/v1beta/models/"+MODEL+":generateContent";
    const upstream=await fetch(api,{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":env.GEMINI_API_KEY},body:JSON.stringify({contents:[{role:"user",parts:[{inlineData:{mimeType:"application/pdf",data:fileBase64}},{text:prompt}]}],generationConfig:{responseMimeType:"application/json",responseSchema:schema,temperature:0.25}})});
    const raw=await upstream.json();if(!upstream.ok)return reply({error:raw?.error?.message||"Gemini API error "+upstream.status},upstream.status);
    const text=(raw?.candidates?.[0]?.content?.parts||[]).map(x=>x.text||"").join("");if(!text)return reply({error:"Gemini returned an empty response."},502);
    const result=JSON.parse(text);const questions=(result.questions||[]).filter(q=>q&&typeof q.text==="string"&&typeof q.answer==="string"&&(q.type==="short"||q.type==="mcq"&&q.options?.length===4&&/^[ABCD]$/.test(q.answer)));
    return reply({subject:result.subject||subject||fileName,questions,model:MODEL});
  } catch(e) { return reply({error:e.message||"Unexpected Worker error."},500); }
}};