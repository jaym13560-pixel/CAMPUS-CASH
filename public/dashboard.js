const $=s=>document.querySelector(s);
const money=n=>'KSh '+Number(n||0).toLocaleString('en-KE');
async function api(url,options={}){const r=await fetch(url,{credentials:'same-origin',headers:{'Content-Type':'application/json'},...options});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.error||'Request failed');return d;}
function esc(v){return String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));}
function empty(s){return '<p class="muted">'+s+'</p>';}
function toast(s){const t=$('#toast');if(!t)return;t.textContent=s;t.classList.add('show');setTimeout(()=>t.classList.remove('show'),3000);}
function setMessage(el,message,ok=false){if(!el)return;el.textContent=message;el.className='form-message'+(ok?' success':'');}
function renderRows(el,rows,emptyText,render){if(el)el.innerHTML=rows.length?rows.map(render).join(''):empty(emptyText);}
async function load(){
 try{
  const me=await api('/api/me');if(!me.user){location.href='/';return;}
  const u=me.user;
  $('#welcomeName').textContent=u.fullName||'Student';
  $('#nameSuffix').textContent=', '+(u.fullName||'').split(' ')[0]+'.';
  $('#profileFullName').value=u.fullName||'';$('#profileEmail').value=u.email||'';$('#profilePhone').value=u.phone||'';$('#profileUniversity').value=u.university||'';
  $('#payoutPhone').textContent=u.phone||'No M-Pesa number saved';
  if(u.role==='admin')$('#adminPanel').hidden=false;
  const [d,a,w,m,surveys]=await Promise.all([api('/api/dashboard'),api('/api/my-applications'),api('/api/my-withdrawals'),api('/api/membership/status'),api('/api/surveys')]);
  $('#balance').textContent=money(d.balance);$('#applicationsCount').textContent=d.applications;$('#pendingCount').textContent=d.pendingWithdrawals;
  renderRows($('#ledgerList'),d.ledger,'No wallet activity yet. Rewards appear after approval.',x=>'<div class="activity-row"><div><b>'+esc(x.description)+'</b><small>'+new Date(x.created_at).toLocaleString()+'</small></div><strong class="'+(x.amount_kes<0?'negative':'positive')+'">'+(x.amount_kes>0?'+':'')+money(x.amount_kes)+'</strong></div>');
  renderRows($('#applicationsList'),a.applications,'You have not applied to any jobs yet.',x=>'<div class="table-row"><b>'+esc(x.title)+'</b><span>'+esc(x.category)+'</span><span>'+money(x.pay_kes)+'</span><em class="status '+esc(x.status)+'">'+esc(x.status)+'</em></div>');
  renderRows($('#taskTimetableList'),a.applications,'No task applications yet. Browse opportunities to get started.',x=>'<div class="table-row"><b>'+esc(x.title)+'</b><span>'+esc(x.category)+'</span><em class="status '+esc(x.status)+'">'+esc(x.status)+'</em></div>');
  renderRows($('#withdrawalsList'),w.withdrawals,'No withdrawal requests yet.',x=>'<div class="table-row"><b>'+money(x.amount_kes)+'</b><span>'+esc(x.phone)+'</span><em class="status '+esc(x.status)+'">'+esc(x.status)+'</em><small>'+new Date(x.created_at).toLocaleDateString()+'</small></div>');
  $('#membershipStatus').textContent=m.membership?'Premium active until '+new Date(m.membership.ends_at).toLocaleDateString():'No active Premium membership.';
  renderRows($('#paymentsList'),m.payments,'No Premium payments yet.',x=>'<div class="table-row"><b>'+money(x.amount_kes)+'</b><span>'+esc(x.phone)+'</span><em class="status '+esc(x.status)+'">'+esc(x.status)+'</em><small>'+new Date(x.created_at).toLocaleString()+(x.mpesa_receipt?' · '+esc(x.mpesa_receipt):'')+'</small></div>');
  renderRows($('#surveyList'),surveys.surveys,'No sponsored surveys are currently available. Check back when a funded campaign is approved.',x=>'<article class="survey-card"><div class="survey-card-head"><b>'+esc(x.title)+'</b><strong>'+money(x.reward_kes)+'</strong></div><p>'+esc(x.description)+'</p><small>Sponsor: '+esc(x.sponsor)+' · '+esc(x.remaining_slots)+' funded places remaining</small><form class="survey-submit-form" data-survey-id="'+x.id+'"><label>Your response<textarea name="response" minlength="10" maxlength="5000" required placeholder="Write your genuine response..."></textarea></label><button class="btn btn-primary" type="submit">Submit for review</button><span class="form-message" role="status"></span></form></article>');
  if(u.role==='admin')await loadAdmin();
 }catch(e){toast(e.message);}
}
async function loadAdmin(){
 const [o,q,students]=await Promise.all([api('/api/admin/overview'),api('/api/admin/review-queue'),api('/api/admin/students')]);
 $('#adminStudents').textContent=o.students;$('#adminJobs').textContent=o.pendingJobs;$('#adminSurveys').textContent=o.pendingSurveys;$('#adminWithdrawals').textContent=o.pendingWithdrawals;
 renderRows($('#adminJobQueue'),q.jobs,'No pending job posts.',x=>'<article class="review-item"><b>'+esc(x.title)+'</b><p>'+esc(x.description)+'</p><small>'+money(x.pay_kes)+' · '+esc(x.creator||'Student')+'</small><div class="review-actions"><button data-kind="job" data-id="'+x.id+'" data-status="approved">Approve</button><button data-kind="job" data-id="'+x.id+'" data-status="rejected">Reject</button></div></article>');
 renderRows($('#adminSurveyQueue'),q.surveys,'No survey submissions waiting.',x=>'<article class="review-item"><b>'+esc(x.full_name)+'</b><p>'+esc(x.response)+'</p><small>'+esc(x.email)+' · Survey #'+x.survey_id+'</small><div class="review-actions"><button data-kind="submission" data-id="'+x.id+'" data-status="approved">Approve reward</button><button data-kind="submission" data-id="'+x.id+'" data-status="rejected">Reject</button></div></article>');
 renderRows($('#adminWithdrawalQueue'),q.withdrawals,'No pending withdrawal requests.',x=>'<article class="review-item"><b>'+esc(x.full_name)+' · '+money(x.amount_kes)+'</b><p>'+esc(x.phone)+'</p><small>'+esc(x.email)+'</small><div class="review-actions"><button data-kind="withdrawal" data-id="'+x.id+'" data-status="paid">Mark paid</button><button data-kind="withdrawal" data-id="'+x.id+'" data-status="rejected">Reject & return</button></div></article>');
 renderRows($('#adminStudentList'),students.students,'No student accounts yet.',x=>'<article class="review-item"><b>'+esc(x.full_name)+'</b><p>'+esc(x.email)+' · '+esc(x.phone||'No phone')+'</p><small>'+esc(x.university)+' · '+esc(x.status)+'</small><div class="review-actions"><button data-kind="student" data-id="'+x.id+'" data-status="'+(x.status==='active'?'suspended':'active')+'">'+(x.status==='active'?'Suspend':'Reactivate')+'</button></div></article>');
 renderRows($('#adminCampaignQueue'),q.campaigns,'No survey campaigns awaiting activation.',x=>'<article class="review-item"><b>'+esc(x.title)+'</b><p>'+esc(x.description)+'</p><small>'+esc(x.sponsor)+' · '+money(x.reward_kes)+' per approved response · '+x.funded_slots+' funded slots</small><div class="review-actions"><button data-kind="campaign" data-id="'+x.id+'" data-status="active">Activate funded campaign</button><button data-kind="campaign" data-id="'+x.id+'" data-status="rejected">Reject</button></div></article>');
}
$('#adminPanel')?.addEventListener('click',async e=>{
 const b=e.target.closest('button[data-kind]');if(!b)return;
 const kind=b.dataset.kind,id=b.dataset.id,status=b.dataset.status;let body={status};
 if(kind==='withdrawal'&&status==='paid'){const receipt=prompt('Enter verified M-Pesa receipt number:');if(!receipt)return;body.receipt=receipt;}
 try{const url=kind==='job'?'/api/admin/jobs/'+id:kind==='submission'?'/api/admin/submissions/'+id:kind==='campaign'?'/api/admin/surveys/'+id:kind==='student'?'/api/admin/students/'+id:'/api/admin/withdrawals/'+id;
  await api(url,{method:'PATCH',body:JSON.stringify(body)});toast('Review action saved.');await load();}catch(err){toast(err.message);}
});
$('#surveyList')?.addEventListener('submit',async e=>{const form=e.target.closest('.survey-submit-form');if(!form)return;e.preventDefault();const msg=form.querySelector('.form-message');setMessage(msg,'Submitting…');try{const out=await api('/api/surveys/'+form.dataset.surveyId+'/submit',{method:'POST',body:JSON.stringify({response:new FormData(form).get('response')})});setMessage(msg,out.message,true);form.querySelector('button').disabled=true;}catch(err){setMessage(msg,err.message);}});
$('#profileForm')?.addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,msg=$('#profileMessage');const body=Object.fromEntries(new FormData(form).entries());setMessage(msg,'Saving account details…');try{const out=await api('/api/profile',{method:'PATCH',body:JSON.stringify(body)});setMessage(msg,out.message,true);$('#welcomeName').textContent=out.user.fullName;$('#nameSuffix').textContent=', '+out.user.fullName.split(' ')[0]+'.';$('#payoutPhone').textContent=out.user.phone||'No M-Pesa number saved';form.querySelector('[name="currentPassword"]').value='';}catch(err){setMessage(msg,err.message);}});
$('#premiumForm')?.addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;setMessage($('#premiumMessage'),'Sending M-Pesa prompt…');try{await api('/api/membership/checkout',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form).entries()))});setMessage($('#premiumMessage'),'M-Pesa request accepted. Check your phone. Premium activates only after payment is confirmed.');for(let i=0;i<30;i++){await new Promise(resolve=>setTimeout(resolve,3000));const m=await api('/api/membership/status');$('#membershipStatus').textContent=m.membership?'Premium active until '+new Date(m.membership.ends_at).toLocaleDateString():'No active Premium membership.';renderRows($('#paymentsList'),m.payments,'No Premium payments yet.',x=>'<div class="table-row"><b>'+money(x.amount_kes)+'</b><span>'+esc(x.phone)+'</span><em class="status '+esc(x.status)+'">'+esc(x.status)+'</em><small>'+new Date(x.created_at).toLocaleString()+(x.mpesa_receipt?' · '+esc(x.mpesa_receipt):'')+'</small></div>');const p=m.payments[0];if(p?.status==='success'){setMessage($('#premiumMessage'),'Payment confirmed. Premium is active for 30 days.',true);break;}if(p?.status==='failed'){setMessage($('#premiumMessage'),'Payment failed: '+(p.result_description||'Please try again later.'));break;}if(i===29)setMessage($('#premiumMessage'),'Still waiting for Safaricom confirmation. Do not submit another request yet.');}}catch(err){setMessage($('#premiumMessage'),err.message);}});
$('#withdrawForm')?.addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget;setMessage($('#withdrawMessage'),'Submitting…');try{const out=await api('/api/withdrawals',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form).entries()))});setMessage($('#withdrawMessage'),out.message,true);form.reset();await load();}catch(err){setMessage($('#withdrawMessage'),err.message);}});
$('#jobCreateForm')?.addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,msg=$('#jobCreateMessage');setMessage(msg,'Submitting opportunity…');try{const out=await api('/api/admin/jobs',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form).entries()))});setMessage(msg,out.message,true);form.reset();await loadAdmin();}catch(err){setMessage(msg,err.message);}});
$('#surveyCreateForm')?.addEventListener('submit',async e=>{e.preventDefault();const form=e.currentTarget,msg=$('#surveyCreateMessage');try{const out=await api('/api/admin/surveys',{method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form).entries()))});setMessage(msg,out.message,true);form.reset();await loadAdmin();}catch(err){setMessage(msg,err.message);}});
$('#logoutBtn')?.addEventListener('click',async()=>{try{await api('/api/auth/logout',{method:'POST'});}finally{location.href='/';}});

const quizQuestions=[
 {q:'Which planet is known as the Red Planet?',a:['Venus','Mars','Jupiter','Mercury'],c:1},
 {q:'What is the capital city of Kenya?',a:['Mombasa','Kisumu','Nairobi','Nakuru'],c:2},
 {q:'How many sides does a hexagon have?',a:['Five','Six','Seven','Eight'],c:1},
 {q:'Which gas do plants absorb during photosynthesis?',a:['Oxygen','Nitrogen','Carbon dioxide','Hydrogen'],c:2},
 {q:'What is the largest ocean on Earth?',a:['Atlantic','Indian','Arctic','Pacific'],c:3}
];
let quizIndex=0,quizScore=0,quizAnswered=false;
function showQuiz(){const q=quizQuestions[quizIndex];$('#quizQuestion').textContent=q.q;$('#quizProgress').textContent='Question '+(quizIndex+1)+' of '+quizQuestions.length+' · Score '+quizScore;$('#quizFeedback').textContent='';$('#quizNext').disabled=true;quizAnswered=false;$('#quizAnswers').innerHTML=q.a.map((a,i)=>'<button type="button" class="quiz-option" data-answer="'+i+'">'+esc(a)+'</button>').join('');}
$('#quizAnswers')?.addEventListener('click',e=>{const b=e.target.closest('[data-answer]');if(!b||quizAnswered)return;quizAnswered=true;const correct=Number(b.dataset.answer)===quizQuestions[quizIndex].c;if(correct)quizScore++;$('#quizAnswers').querySelectorAll('button').forEach(x=>x.disabled=true);setMessage($('#quizFeedback'),correct?'Correct!':'Not quite. Correct answer: '+quizQuestions[quizIndex].a[quizQuestions[quizIndex].c],correct);$('#quizProgress').textContent='Question '+(quizIndex+1)+' of '+quizQuestions.length+' · Score '+quizScore;$('#quizNext').disabled=false;});
$('#quizNext')?.addEventListener('click',()=>{if(quizIndex<quizQuestions.length-1){quizIndex++;showQuiz();}else{setMessage($('#quizFeedback'),'Quiz complete. Your practice score: '+quizScore+'/'+quizQuestions.length+'. This is not a cash reward.',true);$('#quizNext').textContent='Restart quiz';$('#quizNext').disabled=false;$('#quizNext').onclick=()=>{quizIndex=0;quizScore=0;$('#quizNext').textContent='Next question';$('#quizNext').onclick=null;showQuiz();};}});
let mathExpected=0;
function newMath(){const a=2+Math.floor(Math.random()*18),b=2+Math.floor(Math.random()*18),op=Math.floor(Math.random()*3);if(op===0){mathExpected=a+b;$('#mathQuestion').textContent=a+' + '+b+' = ?';}else if(op===1){mathExpected=a+b;$('#mathQuestion').textContent=(a+b)+' − '+b+' = ?';}else{mathExpected=a*b;$('#mathQuestion').textContent=a+' × '+b+' = ?';}$('#mathAnswer').value='';$('#mathFeedback').textContent='';}
$('#mathForm')?.addEventListener('submit',e=>{e.preventDefault();const val=Number($('#mathAnswer').value);setMessage($('#mathFeedback'),val===mathExpected?'Correct answer! Great work.':'Not quite. Try another question.',val===mathExpected);});
$('#mathNext')?.addEventListener('click',newMath);
showQuiz();newMath();

$('#year').textContent=new Date().getFullYear();
const sidebar=$('#dashboardSidebar'),menuButton=$('#sidebarToggle');
menuButton?.addEventListener('click',()=>sidebar?.classList.toggle('open'));
sidebar?.querySelectorAll('.side-link').forEach(link=>link.addEventListener('click',()=>{sidebar.classList.remove('open');sidebar.querySelectorAll('.side-link').forEach(x=>x.classList.remove('active'));link.classList.add('active');}));
document.addEventListener('click',e=>{if(window.innerWidth<=760&&sidebar?.classList.contains('open')&&!sidebar.contains(e.target)&&!menuButton?.contains(e.target))sidebar.classList.remove('open');});
load();
