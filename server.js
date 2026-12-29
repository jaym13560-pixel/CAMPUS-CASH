require('dotenv').config();
const express = require('express');
const session = require('express-session');
const PgSession = require('connect-pg-simple')(session);
const { Pool } = require('pg');
const bcrypt = require('bcryptjs');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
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
  const email=emailOf(req.body.email), password=String(req.body.password||'');
  const r=await query('SELECT * FROM users WHERE email=$1',[email]);
  if(!r.rowCount || !(await bcrypt.compare(password,r.rows[0].password_hash))) return fail(res,401,'Email or password is incorrect.');
  if(r.rows[0].status!=='active') return fail(res,403,'This account is suspended. Contact support.');
  req.session.regenerate(err=>{ if(err) return fail(res,500,'Could not start session.'); req.session.user=userView(r.rows[0]); req.session.save(e=>e?fail(res,500,'Could not save session.'):res.json({user:req.session.user})); });
}));
app.post('/api/auth/logout',(req,res)=>req.session.destroy(()=>res.json({ok:true})));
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
app.get('/api/admin/overview',requireAuth,requireAdmin,asyncRoute(async(_req,res)=>{
  const [users,jobs,surveys,withdrawals]=await Promise.all([
    query('SELECT COUNT(*)::int AS count FROM users WHERE role=\'student\''),
    query("SELECT COUNT(*)::int AS count FROM jobs WHERE status='pending'"),
    query("SELECT COUNT(*)::int AS count FROM survey_submissions WHERE status='pending'"),
    query("SELECT COUNT(*)::int AS count FROM withdrawals WHERE status='pending'")
  ]);res.json({students:users.rows[0].count,pendingJobs:jobs.rows[0].count,pendingSurveys:surveys.rows[0].count,pendingWithdrawals:withdrawals.rows[0].count});
}));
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
app.post('/api/admin/surveys',requireAuth,requireAdmin,asyncRoute(async(req,res)=>{
 const {title,description,sponsor,rewardKes,fundedSlots}=req.body;
 if(!clean(title)||!clean(description)||!clean(sponsor)||!Number.isInteger(Number(rewardKes))||Number(rewardKes)<0||!Number.isInteger(Number(fundedSlots))||Number(fundedSlots)<1)return fail(res,400,'Complete all survey fields with valid reward and funded slots.');
 const r=await query("INSERT INTO surveys(title,description,sponsor,reward_kes,funded_slots,status) VALUES($1,$2,$3,$4,$5,'pending') RETURNING *",[clean(title),clean(description),clean(sponsor),Number(rewardKes),Number(fundedSlots)]);res.status(201).json({survey:r.rows[0],message:'Survey created as pending. Activate only after sponsor funds are confirmed.'});
}));
app.use('/api',(req,res)=>fail(res,404,'API endpoint not found.'));
app.use((err,_req,res,_next)=>{console.error(err);res.status(500).json({error:'Something went wrong. Please try again.'});});
init().then(()=>app.listen(PORT,()=>console.log('CAMPUS CASH running on port '+PORT))).catch(err=>{console.error('Startup failed:',err);process.exit(1);});
