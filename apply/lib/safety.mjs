// Safety primitives: secret masking, honeypot detection and CAPTCHA / human-verification classification.
// The engine never solves or bypasses a CAPTCHA and never answers "are you human" questions; it stops
// and returns captcha_blocked or needs_human:<reason> so an operator can decide.

export const MASK='[masked]';
const SECRET_KEY=/pass(word|wd|phrase)?$|password|passcode|secret|token|otp|verification_?code|security_?code|cookie|authorization|credential/i;
export function isSecretKey(key){return SECRET_KEY.test(String(key||''));}

// Deep-mask an object for logging: secret-looking keys are masked and registered secret strings are
// replaced wherever they appear.
export function maskSecrets(value,secrets=[]){
 const list=[...new Set([].concat(secrets).filter(s=>typeof s==='string'&&s.length>=4))].sort((a,b)=>b.length-a.length);
 const scrub=s=>{let out=s;for(const sec of list)out=out.split(sec).join(MASK);return out;};
 const walk=(v,key)=>{
  if(key&&SECRET_KEY.test(key)&&v!=null&&v!=='')return MASK;
  if(typeof v==='string')return scrub(v);
  if(Array.isArray(v))return v.map(x=>walk(x));
  if(v&&typeof v==='object'){if(v instanceof Error)return scrub(v.message);const o={};for(const [k,x] of Object.entries(v))o[k]=walk(x,k);return o;}
  return v;
 };
 return walk(value);
}

// Structured logger. Every line is masked before it reaches the sink, so a password typed into a
// form, a generated account password or an emailed code never appears in logs.
export function createLogger({sink=line=>process.stderr.write(line+'\n'),secrets=[],now=()=>new Date()}={}){
 const known=new Set(secrets.filter(Boolean));
 const events=[];
 return {
  addSecret(s){if(typeof s==='string'&&s.length>=4)known.add(s);},
  log(event,data={}){const e=maskSecrets({at:now().toISOString(),event,...data},[...known]);events.push(e);sink(JSON.stringify(e));return e;},
  mask(v){return maskSecrets(v,[...known]);},
  events
 };
}

// A field descriptor comes from discovery: {id,name,label,type,visible,ariaHidden,tabIndex,autocomplete,className,offscreen}.
const HONEYPOT_TEXT=/honey ?pot|\bhp[_-]|leave (this )?(field )?(blank|empty)|do not (fill|complete|enter)|don.?t fill|bot[-_ ]?(field|trap|check)|fax_only|url_confirm|\bnobots?\b/i;
export function isHoneypot(f){
 if(!f)return false;
 if(f.type==='hidden'||f.type==='file')return false;
 const text=[f.id,f.name,f.label,f.className,f.placeholder].filter(Boolean).join(' ');
 if(HONEYPOT_TEXT.test(text))return true;
 if(f.ariaHidden&&(f.tabIndex===-1||!f.visible))return true;
 if(f.offscreen&&f.tabIndex===-1)return true;
 return false;
}

// Questions the engine must never answer, even if the operator's sheet seems to cover them.
const HUMAN_QUESTION=/are you (a )?(human|robot|bot)\b|not a robot|prove (that )?you.?re (a )?human|human verification|verify (that )?you are (a )?human|captcha|i am human/i;
export function isHumanVerificationQuestion(label){return HUMAN_QUESTION.test(String(label||''));}

const CHALLENGE_FRAMES=[
 ['recaptcha_challenge',/recaptcha\/(api2|enterprise)\/bframe/i,100],
 ['hcaptcha_challenge',/hcaptcha\.com\/.*(frame=challenge|challenge)|newassets\.hcaptcha\.com.*challenge/i,100],
 ['turnstile',/challenges\.cloudflare\.com|turnstile/i,20],
 ['arkose',/arkoselabs|funcaptcha/i,50],
 ['recaptcha_checkbox',/recaptcha\/(api2|enterprise)\/anchor(?!.*size=invisible)/i,50],
 ['hcaptcha_checkbox',/hcaptcha\.com\/.*(frame=checkbox|checkbox)/i,50]
];
const WIDGETS={recaptcha:'recaptcha_checkbox',hcaptcha:'hcaptcha_checkbox',turnstile:'turnstile',arkose:'arkose'};
// Page-level interstitials only; a form question such as "Are you a robot?" is handled as a question.
const INTERSTITIAL=/verify (that )?you are (a )?human|press (&|and) hold|unusual traffic from your|checking (if the site connection is secure|your browser)|complete the security check|confirm you are human|human verification required|access denied.{0,40}bot/i;
const SPAM_FLAG=/flagged as (possible )?spam|suspected (bot|automated) (activity|submission)|recaptcha (verification|score) failed/i;

// snapshot: {url,text,frames:[{src,visible,width,height}],widgets:[{kind,visible,width,height,invisible}]}
// Returns null when nothing blocks, else {status:'captcha_blocked'|'needs_human:<reason>',reason}.
export function classifyVerification(snapshot){
 if(!snapshot)return null;
 for(const f of snapshot.frames||[]){
  if(!f.visible)continue;
  for(const [reason,re,minH] of CHALLENGE_FRAMES)if(re.test(f.src||'')&&(f.height||0)>=minH)return {status:'captcha_blocked',reason};
 }
 for(const w of snapshot.widgets||[]){
  if(w.visible&&!w.invisible&&WIDGETS[w.kind]&&(w.height||0)>=20)return {status:'captcha_blocked',reason:WIDGETS[w.kind]};
 }
 const text=String(snapshot.text||'').slice(0,6000);
 if(SPAM_FLAG.test(text))return {status:'captcha_blocked',reason:'bot_score_rejected'};
 if(INTERSTITIAL.test(text))return {status:'needs_human:human_verification',reason:'human_verification'};
 return null;
}

// An invisible score-based CAPTCHA (for example a reCAPTCHA v3 badge) does not block filling, but the
// result notes it because submission may be rejected.
export function passiveCaptchaPresent(snapshot){
 return (snapshot?.frames||[]).some(f=>/recaptcha|hcaptcha|turnstile/i.test(f.src||'')&&(!f.visible||/size=invisible/i.test(f.src||'')))
  ||(snapshot?.widgets||[]).some(w=>w.invisible||w.kind==='recaptcha_badge');
}
