require('dotenv').config();
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const fs = require('fs');
const path = require('path');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false });
app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : false);
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: '32kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 250, standardHeaders: true, legacyHeaders: false }));
app.use(session({
  store: new PgSession({ pool, tableName: 'user_sessions', createTableIfMissing: true }),
  secret: process.env.SESSION_SECRET || 'local-development-only-change-this-secret',
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: 'lax', secure: process.env.NODE_ENV === 'production', maxAge: 30 * 24 * 60 * 60 * 1000 }
}));
app.use(express.static(path.join(__dirname, 'public')));

const query = (sql, params=[]) => pool.query(sql, params);
const clean = v => String(v ?? '').trim();
const emailOf = v => clean(v).toLowerCase();
const fail = (res, status, message) => res.status(status).json({ error: message });
const asyncRoute = fn => (req,res,next) => Promise.resolve(fn(req,res,next)).catch(next);
const requireAuth = (req,res,next) => req.session.user ? next() : fail(res,401,'Please sign in to continue.');
const requireAdmin = (req,res,next) => req.session.user?.role === 'admin' ? next() : fail(res,403,'Administrator access required.');
const userView = u => ({ id:u.id, fullName:u.full_name, email:u.email, phone:u.phone, university:u.university, role:u.role, createdAt:u.created_at });

const mpesaConfig = () => {
  const transactionType = process.env.MPESA_TRANSACTION_TYPE || 'CustomerPayBillOnline';
  const required = ['MPESA_CONSUMER_KEY','MPESA_CONSUMER_SECRET','MPESA_SHORTCODE','MPESA_PASSKEY'];
  if (transactionType === 'CustomerBuyGoodsOnline' && !process.env.MPESA_TILL_NUMBER) required.push('MPESA_TILL_NUMBER');
  const missing = required.filter(k => !process.env[k]);
  if (missing.length) throw new Error('M-Pesa is not configured yet. Add the Daraja settings in Render.');
  const env = (process.env.MPESA_ENV || 'sandbox').toLowerCase();
  if (!['sandbox','production'].includes(env)) throw new Error('MPESA_ENV must be sandbox or production.');
  const base = env === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';
  if (!['CustomerPayBillOnline','CustomerBuyGoodsOnline'].includes(transactionType)) throw new Error('MPESA_TRANSACTION_TYPE must be CustomerPayBillOnline or CustomerBuyGoodsOnline.');
  return { base, shortcode: process.env.MPESA_SHORTCODE,
    partyB: transactionType === 'CustomerBuyGoodsOnline' ? process.env.MPESA_TILL_NUMBER : process.env.MPESA_SHORTCODE,
    passkey: process.env.MPESA_PASSKEY, transactionType };
};
const mpesaTimestamp = () => {
  const parts = new Intl.DateTimeFormat('en-GB',{timeZone:'Africa/Nairobi',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'}).formatToParts(new Date());
  const v = Object.fromEntries(parts.map(p=>[p.type,p.value]));
  return v.year+v.month+v.day+v.hour+v.minute+v.second;
};
const normalizeMpesaPhone = value => {
  let p = String(value || '').replace(/[\s()+-]/g,'');
  if (p.startsWith('0')) p = '254' + p.slice(1);
  if (p.startsWith('7') || p.startsWith('1')) p = '254' + p;
  return /^254[17]\d{8}$/.test(p) ? p : null;
};
let mpesaTokenCache = { token: null, expiresAt: 0 };
async function mpesaToken(cfg) {
  if (mpesaTokenCache.token && mpesaTokenCache.expiresAt > Date.now()+60000) return mpesaTokenCache.token;
  const auth = Buffer.from(process.env.MPESA_CONSUMER_KEY + ':' + process.env.MPESA_CONSUMER_SECRET).toString('base64');
  const r = await fetch(cfg.base + '/oauth/v1/generate?grant_type=client_credentials',{headers:{Authorization:'Basic '+auth}});
  const data = await r.json();
  if (!r.ok || !data.access_token) throw new Error('Could not authenticate with M-Pesa Daraja.');
  mpesaTokenCache = { token:data.access_token, expiresAt:Date.now()+(Number(data.expires_in||3600)*1000) };
  return data.access_token;
}
function mpesaPassword(cfg, timestamp) {
  return Buffer.from(cfg.shortcode + cfg.passkey + timestamp).toString('base64');
}
async function queryMpesaCheckout(cfg, checkoutRequestId) {
  const token = await mpesaToken(cfg), timestamp = mpesaTimestamp();
  const r = await fetch(cfg.base + '/mpesa/stkpushquery/v1/query',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},
    body:JSON.stringify({BusinessShortCode:cfg.shortcode,Password:mpesaPassword(cfg,timestamp),Timestamp:timestamp,CheckoutRequestID:checkoutRequestId})});
  const data = await r.json().catch(()=>({}));
  if (!r.ok) throw new Error('M-Pesa payment verification request failed.');
  return data;
}
async function activateMembershipForPayment(paymentId, receipt) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const p = await client.query("SELECT * FROM payments WHERE id=$1 FOR UPDATE",[paymentId]);
    if (!p.rowCount) { await client.query('ROLLBACK'); return false; }
    const row = p.rows[0];
    if (row.status === 'success') { await client.query('COMMIT'); return true; }
    if (receipt) {
      const duplicate = await client.query('SELECT id FROM payments WHERE mpesa_receipt=$1 AND id<>$2',[receipt,paymentId]);
      if (duplicate.rowCount) { await client.query('ROLLBACK'); return false; }
    }
    await client.query("UPDATE payments SET status='success',mpesa_receipt=$1,result_code='0',result_description='Payment verified by STK query',paid_at=NOW(),updated_at=NOW() WHERE id=$2",[receipt||null,paymentId]);
    await client.query("UPDATE memberships SET status='expired' WHERE user_id=$1 AND status='active' AND ends_at<=NOW()",[row.user_id]);
    await client.query("INSERT INTO memberships(user_id,starts_at,ends_at,amount_kes,payment_reference,status) VALUES($1,NOW(),NOW()+INTERVAL '30 days',$2,$3,'active') ON CONFLICT DO NOTHING",[row.user_id,row.amount_kes,'mpesa-payment-'+paymentId]);
    await client.query('COMMIT');
    return true;
  } catch(e) { await client.query('ROLLBACK'); throw e; } finally { client.release(); }
}


async function init() {
  if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required. Configure PostgreSQL before starting the app.');
  if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) throw new Error('SESSION_SECRET must be set to a random value of at least 32 characters.');
  const schema = fs.readFileSync(path.join(__dirname,'schema.sql'),'utf8');
  await query(schema);
  const email = emailOf(process.env.ADMIN_EMAIL);
  const password = clean(process.env.ADMIN_PASSWORD);
  if (email && password && password !== 'change-this-immediately') {
    const exists = await query('SELECT id FROM users WHERE email=$1',[email]);
    if (!exists.rowCount) {
      const hash = await bcrypt.hash(password,12);
      await query("INSERT INTO users(full_name,email,university,password_hash,role) VALUES($1,$2,$3,$4,'admin')",['CAMPUS CASH Admin',email,'Platform',hash]);
      console.log('Initial administrator account created.');
    }
  }
}
app.get('/api/health', asyncRoute(async (_req,res) => { await query('SELECT 1'); res.json({status:'ok',service:'campus-cash'}); }));
app.get('/api/me', (req,res) => res.json({ user:req.session.user || null }));

app.post('/api/membership/checkout',requireAuth,asyncRoute(async(req,res)=>{
  let cfg;
  try { cfg=mpesaConfig(); } catch(e) { return fail(res,503,e.message); }
  const phone=normalizeMpesaPhone(req.body.phone);
  if(!phone) return fail(res,400,'Enter a valid Safaricom number, e.g. 0712345678 or 254712345678.');
  const active=await query("SELECT id,ends_at FROM memberships WHERE user_id=$1 AND status='active' AND ends_at>NOW() ORDER BY ends_at DESC LIMIT 1",[req.session.user.id]);
  if(active.rowCount) return fail(res,409,'Your Premium membership is already active until '+active.rows[0].ends_at.toISOString()+'.');
  const pending=await query("SELECT id FROM payments WHERE user_id=$1 AND purpose='premium_membership' AND status='pending' AND created_at>NOW()-INTERVAL '10 minutes' ORDER BY id DESC LIMIT 1",[req.session.user.id]);
  if(pending.rowCount) return fail(res,409,'You already have a pending M-Pesa request. Check your phone or wait a few minutes before trying again.');
  const ref='CC'+Date.now().toString().slice(-8)+Math.floor(Math.random()*90+10);
  const created=await query("INSERT INTO payments(user_id,purpose,amount_kes,phone,account_reference) VALUES($1,'premium_membership',200,$2,$3) RETURNING id",[req.session.user.id,phone,ref]);
  const paymentId=created.rows[0].id;
  try {
    const token=await mpesaToken(cfg), timestamp=mpesaTimestamp();
    const callback=process.env.MPESA_CALLBACK_URL || (process.env.APP_BASE_URL || '').replace(/\/$/,'')+'/api/payments/mpesa/callback';
    if(!callback.startsWith('https://')) throw new Error('Set MPESA_CALLBACK_URL to the public HTTPS callback URL in Render.');
    const payload={BusinessShortCode:cfg.shortcode,Password:mpesaPassword(cfg,timestamp),Timestamp:timestamp,TransactionType:cfg.transactionType,
      Amount:200,PartyA:phone,PartyB:cfg.partyB,PhoneNumber:phone,CallBackURL:callback,AccountReference:ref,TransactionDesc:'CAMPUS CASH Premium'};
    const r=await fetch(cfg.base+'/mpesa/stkpush/v1/processrequest',{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const data=await r.json().catch(()=>({}));
    if(!r.ok || data.ResponseCode!=='0' || !data.CheckoutRequestID) {
      await query("UPDATE payments SET status='failed',result_code=$1,result_description=$2,updated_at=NOW() WHERE id=$3",[String(data.errorCode||data.ResponseCode||'REQUEST_FAILED'),String(data.errorMessage||data.ResponseDescription||'Daraja did not accept the STK request'),paymentId]);
      return fail(res,502,data.errorMessage||data.ResponseDescription||'M-Pesa could not start the payment. Please try again.');
    }
    await query('UPDATE payments SET merchant_request_id=$1,checkout_request_id=$2,updated_at=NOW() WHERE id=$3',[data.MerchantRequestID,data.CheckoutRequestID,paymentId]);
    res.status(202).json({paymentId,checkoutRequestId:data.CheckoutRequestID,message:'STK prompt sent. Enter your M-Pesa PIN on your phone; Premium activates only after payment confirmation.'});
  } catch(e) {
    await query("UPDATE payments SET status='failed',result_description=$1,updated_at=NOW() WHERE id=$2",[e.message,paymentId]);
    throw e;
  }
}));
app.post('/api/payments/mpesa/callback',asyncRoute(async(req,res)=>{
  res.json({ResultCode:0,ResultDesc:'Accepted'});
  const cb=req.body?.Body?.stkCallback;
  if(!cb?.CheckoutRequestID) return;
  const found=await query('SELECT * FROM payments WHERE checkout_request_id=$1',[cb.CheckoutRequestID]);
  if(!found.rowCount || found.rows[0].status==='success') return;
  const row=found.rows[0];
  await query('UPDATE payments SET callback_payload=$1,result_code=$2,result_description=$3,updated_at=NOW() WHERE id=$4',[JSON.stringify(req.body),String(cb.ResultCode),String(cb.ResultDesc||''),row.id]);
  if(Number(cb.ResultCode)!==0) {
    await query("UPDATE payments SET status='failed',updated_at=NOW() WHERE id=$1 AND status='pending'",[row.id]);
    return;
  }
  try {
    const cfg=mpesaConfig();
    const verified=await queryMpesaCheckout(cfg,cb.CheckoutRequestID);
    if(String(verified.ResultCode)==='0') {
      const meta=cb.CallbackMetadata?.Item||[];
      const receipt=meta.find(x=>x.Name==='MpesaReceiptNumber')?.Value;
      const amount=Number(meta.find(x=>x.Name==='Amount')?.Value);
      const paidPhone=String(meta.find(x=>x.Name==='PhoneNumber')?.Value||'');
      if(amount===row.amount_kes && (!paidPhone || paidPhone===row.phone)) await activateMembershipForPayment(row.id,receipt?String(receipt):null);
    }
  } catch(e) { console.error('M-Pesa callback verification deferred:',e.message); }
}));
app.get('/api/membership/status',requireAuth,asyncRoute(async(req,res)=>{
  const m=await query("SELECT id,starts_at,ends_at,amount_kes,status FROM memberships WHERE user_id=$1 AND status='active' AND ends_at>NOW() ORDER BY ends_at DESC LIMIT 1",[req.session.user.id]);
  const p=await query("SELECT id,amount_kes,phone,status,result_description,created_at,paid_at,mpesa_receipt FROM payments WHERE user_id=$1 AND purpose='premium_membership' ORDER BY created_at DESC LIMIT 10",[req.session.user.id]);
  res.json({membership:m.rows[0]||null,payments:p.rows});
}));

app.post('/api/auth/register', asyncRoute(async (req,res) => {
  const fullName=clean(req.body.fullName), email=emailOf(req.body.email), phone=clean(req.body.phone), university=clean(req.body.university), password=String(req.body.password||'');
  if (!fullName || !email || !university || password.length < 8) return fail(res,400,'Enter your name, email, university and a password of at least 8 characters.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res,400,'Enter a valid email address.');
  const hash=await bcrypt.hash(password,12);
  try {
    const r=await query('INSERT INTO users(full_name,email,phone,university,password_hash) VALUES($1,$2,$3,$4,$5) RETURNING *',[fullName,email,phone,university,hash]);
    req.session.user=userView(r.rows[0]); res.status(201).json({user:req.session.user});
  } catch(e) { if(e.code==='23505') return fail(res,409,'An account with this email already exists.'); throw e; }
}));
app.post('/api/auth/login', asyncRoute(async (req,res) => {
  const identifier=clean(req.body.email||req.body.identifier).toLowerCase(), digits=identifier.replace(/\D/g,'');
  const password=String(req.body.password||'');
  if(!identifier||!password) return fail(res,400,'Enter your email or phone number and password.');
  const r=await query("SELECT * FROM users WHERE lower(email)=$1 OR ($2 <> '' AND regexp_replace(COALESCE(phone,''),'[^0-9]','','g')=$2) LIMIT 1",[identifier,digits]);
  if(!r.rowCount || !(await bcrypt.compare(password,r.rows[0].password_hash))) return fail(res,401,'Email/phone number or password is incorrect.');
  if(r.rows[0].status!=='active') return fail(res,403,'This account is suspended. Contact support.');
  req.session.regenerate(err=>{ if(err) return fail(res,500,'Could not start session.'); req.session.user=userView(r.rows[0]); req.session.save(e=>e?fail(res,500,'Could not save session.'):res.json({user:req.session.user})); });
}));
app.post('/api/auth/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));
app.patch('/api/profile',requireAuth,asyncRoute(async(req,res)=>{
  const fullName=clean(req.body.fullName),email=emailOf(req.body.email),phone=clean(req.body.phone),university=clean(req.body.university),currentPassword=String(req.body.currentPassword||'');
  if(!fullName||fullName.length>120||!email||!university||university.length>160||phone.length>30) return fail(res,400,'Complete your name, email, phone number and university.');
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return fail(res,400,'Enter a valid email address.');
  if(phone&&!normalizeMpesaPhone(phone)) return fail(res,400,'Enter a valid Kenyan mobile number.');
  if(!currentPassword) return fail(res,400,'Enter your current password to confirm these changes.');
  const current=await query('SELECT password_hash FROM users WHERE id=$1',[req.session.user.id]);
  if(!current.rowCount||!(await bcrypt.compare(currentPassword,current.rows[0].password_hash))) return fail(res,403,'Your current password is incorrect.');
  try{
    const normalizedPhone=phone?normalizeMpesaPhone(phone):'';
     const updated=await query('UPDATE users SET full_name=$1,email=$2,phone=$3,university=$4 WHERE id=$5 RETURNING *',[fullName,email,normalizedPhone,university,req.session.user.id]);
    req.session.user=userView(updated.rows[0]);
    res.json({user:req.session.user,message:'Your account details have been updated.'});
  }catch(e){if(e.code==='23505')return fail(res,409,'That email address is already registered.');throw e;}
}));
app.get('/api/dashboard',requireAuth,asyncRoute(async(req,res)=>{
  const id=req.session.user.id;
  const [bal,apps,withdrawals,ledger]=await Promise.all([
    query('SELECT COALESCE(SUM(amount_kes),0)::int AS balance FROM wallet_ledger WHERE user_id=$1',[id]),
    query('SELECT COUNT(*)::int AS count FROM job_applications WHERE user_id=$1',[id]),
    query("SELECT COUNT(*)::int AS count FROM withdrawals WHERE user_id=$1 AND status='pending'",[id]),
    query('SELECT * FROM wallet_ledger WHERE user_id=$1 ORDER BY created_at DESC LIMIT 8',[id])
  ]);
  res.json({balance:bal.rows[0].balance,applications:apps.rows[0].count,pendingWithdrawals:withdrawals.rows[0].count,ledger:ledger.rows});
}));
app.get('/api/jobs',asyncRoute(async(_req,res)=>{const r=await query("SELECT id,title,category,description,requirements,pay_kes,slots,created_at FROM jobs WHERE status='approved' AND slots>0 ORDER BY created_at DESC LIMIT 100");res.json({jobs:r.rows});}));
app.post('/api/jobs',requireAuth,asyncRoute(async(req,res)=>{
  const {title,category,description,requirements='',payKes,slots}=req.body;
  if(!clean(title)||!clean(category)||!clean(description)||!Number.isInteger(Number(payKes))||Number(payKes)<0||!Number.isInteger(Number(slots))||Number(slots)<1) return fail(res,400,'Complete all required job fields with a valid pay and number of slots.');
  const r=await query('INSERT INTO jobs(title,category,description,requirements,pay_kes,slots,created_by) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *',[clean(title),clean(category),clean(description),clean(requirements),Number(payKes),Number(slots),req.session.user.id]);
  res.status(201).json({job:r.rows[0],message:'Job submitted for administrator review.'});
}));
app.post('/api/jobs/:id/apply',requireAuth,asyncRoute(async(req,res)=>{
  const job=await query("SELECT id FROM jobs WHERE id=$1 AND status='approved' AND slots>0",[req.params.id]);
  if(!job.rowCount) return fail(res,404,'This opportunity is no longer available.');
  try { const r=await query('INSERT INTO job_applications(job_id,user_id,message) VALUES($1,$2,$3) RETURNING id',[req.params.id,req.session.user.id,clean(req.body.message)]);res.status(201).json({applicationId:r.rows[0].id,message:'Application submitted.'});}
  catch(e){if(e.code==='23505')return fail(res,409,'You have already applied for this opportunity.');throw e;}
}));
app.get('/api/surveys',asyncRoute(async(_req,res)=>{const r=await query("SELECT id,title,description,sponsor,reward_kes,funded_slots-approved_slots AS remaining_slots FROM surveys WHERE status='active' AND approved_slots<funded_slots ORDER BY created_at DESC");res.json({surveys:r.rows});}));
app.post('/api/surveys/:id/submit',requireAuth,asyncRoute(async(req,res)=>{
  const response=clean(req.body.response);if(response.length<10)return fail(res,400,'Please provide a meaningful survey response.');
  const s=await query("SELECT id FROM surveys WHERE id=$1 AND status='active' AND approved_slots<funded_slots",[req.params.id]);if(!s.rowCount)return fail(res,404,'Survey is unavailable.');
  try{const r=await query('INSERT INTO survey_submissions(survey_id,user_id,response) VALUES($1,$2,$3) RETURNING id',[req.params.id,req.session.user.id,response]);res.status(201).json({submissionId:r.rows[0].id,message:'Submitted for review. Rewards are credited only after approval and sponsor-funding verification.'});}
  catch(e){if(e.code==='23505')return fail(res,409,'You have already submitted this survey.');throw e;}
}));
app.post('/api/withdrawals',requireAuth,asyncRoute(async(req,res)=>{
  const amount=Number(req.body.amount),phone=clean(req.body.phone);
  if(!Number.isInteger(amount)||amount<500||!/^254[17]\d{8}$/.test(phone))return fail(res,400,'Minimum withdrawal is KSh 500. Enter an M-Pesa number in 2547XXXXXXXX or 2541XXXXXXXX format.');
  const client=await pool.connect();
  try{await client.query('BEGIN');
    await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[req.session.user.id]);
    const b=await client.query('SELECT COALESCE(SUM(amount_kes),0)::int AS balance FROM wallet_ledger WHERE user_id=$1',[req.session.user.id]);
    if(b.rows[0].balance<amount){await client.query('ROLLBACK');return fail(res,400,'Insufficient available balance.');}
    const w=await client.query('INSERT INTO withdrawals(user_id,amount_kes,phone) VALUES($1,$2,$3) RETURNING id',[req.session.user.id,amount,phone]);
    await client.query('INSERT INTO wallet_ledger(user_id,amount_kes,entry_type,reference,description) VALUES($1,$2,\'withdrawal\',$3,$4)',[req.session.user.id,-amount,'withdrawal-request-'+w.rows[0].id,'Withdrawal requested']);
    await client.query('COMMIT');res.status(201).json({withdrawalId:w.rows[0].id,message:'Withdrawal request received. Payments are reviewed and processed manually; no withdrawal fee is charged.'});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.get('/api/my-applications',requireAuth,asyncRoute(async(req,res)=>{const r=await query('SELECT a.id,a.status,a.created_at,j.title,j.category,j.pay_kes FROM job_applications a JOIN jobs j ON j.id=a.job_id WHERE a.user_id=$1 ORDER BY a.created_at DESC LIMIT 50',[req.session.user.id]);res.json({applications:r.rows});}));
app.get('/api/my-withdrawals',requireAuth,asyncRoute(async(req,res)=>{const r=await query('SELECT id,amount_kes,phone,status,mpesa_receipt,admin_note,created_at,processed_at FROM withdrawals WHERE user_id=$1 ORDER BY created_at DESC LIMIT 50',[req.session.user.id]);res.json({withdrawals:r.rows});}));

const photoUpload=multer({storage:multer.memoryStorage(),limits:{fileSize:5*1024*1024,files:1},fileFilter:(_req,file,cb)=>cb(null,['image/jpeg','image/png','image/webp'].includes(file.mimetype))});
app.get('/api/photo-tasks',requireAuth,asyncRoute(async(req,res)=>{
 const [tasks,mine]=await Promise.all([
  query("SELECT id,title,description,category,reward_kes,sponsor,funded_slots-approved_slots AS remaining_slots FROM photo_tasks WHERE status='active' AND approved_slots<funded_slots ORDER BY created_at DESC"),
  query("SELECT ps.id,ps.task_id,ps.status,ps.caption,ps.created_at,pt.title FROM photo_submissions ps JOIN photo_tasks pt ON pt.id=ps.task_id WHERE ps.user_id=$1 ORDER BY ps.created_at DESC LIMIT 50",[req.session.user.id])
 ]);
 res.json({tasks:tasks.rows,submissions:mine.rows});
}));
app.post('/api/photo-tasks/:id/submit',requireAuth,photoUpload.single('photo'),asyncRoute(async(req,res)=>{
 if(!req.file)return fail(res,400,'Upload a JPEG, PNG or WebP photo up to 5 MB.');
 const caption=clean(req.body.caption||'');if(caption.length>500)return fail(res,400,'Caption must be 500 characters or fewer.');
 const consent=req.body.consentPublication==='true';
 const task=await query("SELECT id FROM photo_tasks WHERE id=$1 AND status='active' AND approved_slots<funded_slots",[req.params.id]);
 if(!task.rowCount)return fail(res,404,'This photo task is not available.');
 try{
  const out=await query('INSERT INTO photo_submissions(task_id,user_id,photo,mime_type,file_size,caption,consent_publication) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[req.params.id,req.session.user.id,req.file.buffer,req.file.mimetype,req.file.size,caption,consent]);
  res.status(201).json({id:out.rows[0].id,message:'Photo uploaded privately and sent for review. It will not be published unless you separately consent and an administrator approves it.'});
 }catch(e){if(e.code==='23505')return fail(res,409,'You have already submitted a photo for this task.');throw e;}
}));
app.get('/api/photo-submissions/:id/photo',requireAuth,asyncRoute(async(req,res)=>{
 const p=await query("SELECT photo,mime_type,user_id FROM photo_submissions WHERE id=$1",[req.params.id]);
 if(!p.rowCount)return fail(res,404,'Photo not found.');
 if(req.session.user.role!=='admin'&&String(p.rows[0].user_id)!==String(req.session.user.id))return fail(res,403,'You cannot view this photo.');
 res.set('Content-Type',p.rows[0].mime_type);res.set('Cache-Control','private, no-store');res.set('X-Content-Type-Options','nosniff');res.send(p.rows[0].photo);
}));
app.get('/api/admin/photo-review',requireAuth,requireAdmin,asyncRoute(async(_req,res)=>{
 const [tasks,submissions]=await Promise.all([
  query("SELECT * FROM photo_tasks WHERE status IN ('pending','active','paused') ORDER BY created_at DESC"),
  query("SELECT ps.id,ps.task_id,ps.caption,ps.consent_publication,ps.status,ps.created_at,u.full_name,u.email,pt.title,pt.reward_kes,pt.funded_slots,pt.approved_slots FROM photo_submissions ps JOIN users u ON u.id=ps.user_id JOIN photo_tasks pt ON pt.id=ps.task_id WHERE ps.status='pending' ORDER BY ps.created_at")
 ]);
 res.json({tasks:tasks.rows,submissions:submissions.rows});
}));
app.post('/api/admin/photo-tasks',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const title=clean(req.body.title),description=clean(req.body.description),sponsor=clean(req.body.sponsor),category=clean(req.body.category||'General');
 const reward=Number(req.body.rewardKes),slots=Number(req.body.fundedSlots);
 if(!title||title.length>120||!description||description.length>2500||!sponsor||sponsor.length>120||!Number.isInteger(reward)||reward<0||!Number.isInteger(slots)||slots<1||slots>500)return fail(res,400,'Enter valid task details, sponsor, reward and funded slots.');
 const t=await query("INSERT INTO photo_tasks(title,description,category,reward_kes,funded_slots,sponsor,created_by,status) VALUES($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING id,title,status",[title,description,category,reward,slots,sponsor,req.session.user.id]);
 res.status(201).json({task:t.rows[0],message:'Photo task saved as pending. Activate it only after the sponsor reward budget is received and verified.'});
}));
app.patch('/api/admin/photo-tasks/:id',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const status=clean(req.body.status);if(!['active','paused','closed','rejected'].includes(status))return fail(res,400,'Invalid photo task status.');
 const t=await query('UPDATE photo_tasks SET status=$1 WHERE id=$2 RETURNING id,status',[status,req.params.id]);if(!t.rowCount)return fail(res,404,'Photo task not found.');
 res.json({task:t.rows[0]});
}));
app.patch('/api/admin/photo-submissions/:id',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const status=clean(req.body.status);if(!['approved','rejected'].includes(status))return fail(res,400,'Choose approve or reject.');
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const q=await client.query("SELECT ps.*,pt.reward_kes,pt.funded_slots,pt.approved_slots FROM photo_submissions ps JOIN photo_tasks pt ON pt.id=ps.task_id WHERE ps.id=$1 FOR UPDATE OF ps,pt",[req.params.id]);
  if(!q.rowCount||q.rows[0].status!=='pending'){await client.query('ROLLBACK');return fail(res,404,'Pending photo submission not found.');}
  const row=q.rows[0];
  if(status==='approved'&&row.approved_slots>=row.funded_slots){await client.query('ROLLBACK');return fail(res,409,'All funded places for this photo task have been used.');}
  await client.query('UPDATE photo_submissions SET status=$1,reviewed_by=$2,reviewed_at=NOW() WHERE id=$3',[status,req.session.user.id,row.id]);
  if(status==='approved'){
   await client.query('UPDATE photo_tasks SET approved_slots=approved_slots+1 WHERE id=$1',[row.task_id]);
   if(row.reward_kes>0)await client.query("INSERT INTO wallet_ledger(user_id,amount_kes,entry_type,reference,description,created_by) VALUES($1,$2,'adjustment',$3,$4,$5)",[row.user_id,row.reward_kes,'photo-task-'+row.id,'Approved photo task reward',req.session.user.id]);
  }
  await client.query('COMMIT');res.json({message:status==='approved'?'Photo approved'+(row.reward_kes>0?' and reward credited.':'.'):'Photo rejected.'});
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.get('/api/admin/overview',requireAuth,requireAdmin,asyncRoute(async(_req,res)=>{
  const [users,jobs,surveys,withdrawals]=await Promise.all([
    query('SELECT COUNT(*)::int AS count FROM users WHERE role=\'student\''),
    query("SELECT COUNT(*)::int AS count FROM jobs WHERE status='pending'"),
    query("SELECT COUNT(*)::int AS count FROM survey_submissions WHERE status='pending'"),
    query("SELECT COUNT(*)::int AS count FROM withdrawals WHERE status='pending'")
  ]);res.json({students:users.rows[0].count,pendingJobs:jobs.rows[0].count,pendingSurveys:surveys.rows[0].count,pendingWithdrawals:withdrawals.rows[0].count});
}));
app.get('/api/admin/students',requireAuth,requireAdmin,asyncRoute(async(_req,res)=>{const r=await query("SELECT id,full_name,email,phone,university,status,created_at FROM users WHERE role='student' ORDER BY created_at DESC LIMIT 200");res.json({students:r.rows});}));
app.patch('/api/admin/students/:id',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{const status=clean(req.body.status);if(!['active','suspended'].includes(status))return fail(res,400,'Choose active or suspended.');const r=await query("UPDATE users SET status=$1 WHERE id=$2 AND role='student' RETURNING id,full_name,status",[status,req.params.id]);if(!r.rowCount)return fail(res,404,'Student account not found.');res.json({student:r.rows[0],message:'Student account status updated.'});}));
app.get('/api/admin/review-queue',requireAuth,requireAdmin,asyncRoute(async(_req,res)=>{
 const [jobs,surveys,withdrawals,campaigns]=await Promise.all([
  query("SELECT j.*,u.full_name AS creator FROM jobs j LEFT JOIN users u ON u.id=j.created_by WHERE j.status='pending' ORDER BY j.created_at"),
  query("SELECT s.*,u.full_name,u.email FROM survey_submissions s JOIN users u ON u.id=s.user_id WHERE s.status='pending' ORDER BY s.created_at"),
  query("SELECT w.*,u.full_name,u.email FROM withdrawals w JOIN users u ON u.id=w.user_id WHERE w.status='pending' ORDER BY w.created_at"),
  query("SELECT * FROM surveys WHERE status='pending' ORDER BY created_at")
 ]);res.json({jobs:jobs.rows,surveys:surveys.rows,withdrawals:withdrawals.rows,campaigns:campaigns.rows});
}));
app.patch('/api/admin/jobs/:id',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const status=clean(req.body.status);if(!['approved','rejected','closed'].includes(status))return fail(res,400,'Invalid job status.');
 const r=await query("UPDATE jobs SET status=$1 WHERE id=$2 AND status='pending' RETURNING id,status",[status,req.params.id]);if(!r.rowCount)return fail(res,404,'Pending job not found.');res.json({job:r.rows[0]});
}));
app.patch('/api/admin/surveys/:id',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const {status}=req.body;if(!['active','paused','rejected','closed'].includes(status))return fail(res,400,'Invalid survey status.');
 const r=await query("UPDATE surveys SET status=$1 WHERE id=$2 RETURNING id,status",[status,req.params.id]);if(!r.rowCount)return fail(res,404,'Survey not found.');res.json({survey:r.rows[0]});
}));
app.patch('/api/admin/submissions/:id',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const status=clean(req.body.status);if(!['approved','rejected'].includes(status))return fail(res,400,'Invalid review decision.');
 const client=await pool.connect();
 try{await client.query('BEGIN');const s=await client.query("SELECT ss.*,s.reward_kes,s.funded_slots,s.approved_slots FROM survey_submissions ss JOIN surveys s ON s.id=ss.survey_id WHERE ss.id=$1 FOR UPDATE OF ss,s",[req.params.id]);
 if(!s.rowCount||s.rows[0].status!=='pending'){await client.query('ROLLBACK');return fail(res,404,'Pending submission not found.');}
 const row=s.rows[0];if(status==='approved'&&row.approved_slots>=row.funded_slots){await client.query('ROLLBACK');return fail(res,409,'All sponsor-funded survey slots have been used.');}
 await client.query('UPDATE survey_submissions SET status=$1,reviewed_by=$2,reviewed_at=NOW() WHERE id=$3',[status,req.session.user.id,req.params.id]);
 if(status==='approved'){await client.query('UPDATE surveys SET approved_slots=approved_slots+1 WHERE id=$1',[row.survey_id]);await client.query('INSERT INTO wallet_ledger(user_id,amount_kes,entry_type,reference,description,created_by) VALUES($1,$2,\'survey_reward\',$3,$4,$5)',[row.user_id,row.reward_kes,'survey-'+req.params.id,'Approved sponsor-funded survey reward',req.session.user.id]);}
 await client.query('COMMIT');res.json({status,message:status==='approved'?'Submission approved and reward credited.':'Submission rejected.'});
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.patch('/api/admin/withdrawals/:id',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const {status,receipt='',note=''}=req.body;if(!['paid','rejected'].includes(status))return fail(res,400,'Choose paid or rejected.');
 const client=await pool.connect();
 try{await client.query('BEGIN');const w=await client.query("SELECT * FROM withdrawals WHERE id=$1 AND status='pending' FOR UPDATE",[req.params.id]);if(!w.rowCount){await client.query('ROLLBACK');return fail(res,404,'Pending withdrawal not found.');}
 const row=w.rows[0];if(status==='rejected'){await client.query('INSERT INTO wallet_ledger(user_id,amount_kes,entry_type,reference,description,created_by) VALUES($1,$2,\'reversal\',$3,$4,$5)',[row.user_id,row.amount_kes,'withdrawal-reversal-'+row.id,'Rejected withdrawal returned to wallet',req.session.user.id]);}
 await client.query("UPDATE withdrawals SET status=$1,mpesa_receipt=$2,admin_note=$3,processed_by=$4,processed_at=NOW() WHERE id=$5",[status,clean(receipt),clean(note),req.session.user.id,row.id]);await client.query('COMMIT');res.json({message:status==='paid'?'Marked paid. Verify the M-Pesa transaction before using this status.':'Withdrawal rejected and funds returned.'});
 }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
}));
app.post('/api/admin/jobs',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const title=clean(req.body.title),category=clean(req.body.category),description=clean(req.body.description),requirements=clean(req.body.requirements||'');
 const payKes=Number(req.body.payKes),slots=Number(req.body.slots);
 if(!title||title.length>120||!category||category.length>60||!description||description.length>3000||requirements.length>2000||!Number.isInteger(payKes)||payKes<0||!Number.isInteger(slots)||slots<1||slots>500)return fail(res,400,'Check the opportunity details, pay and available positions.');
 const r=await query("INSERT INTO jobs(title,category,description,requirements,pay_kes,slots,created_by,status) VALUES($1,$2,$3,$4,$5,$6,$7,'pending') RETURNING id,title,status",[title,category,description,requirements,payKes,slots,req.session.user.id]);
 res.status(201).json({job:r.rows[0],message:'Opportunity submitted. It will appear publicly after approval.'});
}));
app.post('/api/admin/surveys',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const {title,description,sponsor,rewardKes,fundedSlots}=req.body;
 if(!clean(title)||!clean(description)||!clean(sponsor)||!Number.isInteger(Number(rewardKes))||Number(rewardKes)<0||!Number.isInteger(Number(fundedSlots))||Number(fundedSlots)<1)return fail(res,400,'Complete all survey fields with valid reward and funded slots.');
 const r=await query("INSERT INTO surveys(title,description,sponsor,reward_kes,funded_slots,status) VALUES($1,$2,$3,$4,$5,'pending') RETURNING *",[clean(title),clean(description),clean(sponsor),Number(rewardKes),Number(fundedSlots)]);res.status(201).json({survey:r.rows[0],message:'Survey created as pending. Activate only after sponsor funds are confirmed.'});
}));
app.use('/api',(req,res)=>fail(res,404,'API endpoint not found.'));
app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:'Something went wrong. Please try again.'});});
init().then(()=>app.listen(PORT,()=>console.log('CAMPUS CASH running on port '+PORT))).catch(err=>{console.error('Startup failed:',err);process.exit(1);});
