/* Admin-only operational console. Data access is enforced again by the server. */
(() => {
  const $ = id => document.getElementById(id);
  if (!document.body.classList.contains("admin-page")) return;
  const state = { section: "users", page: 1, limit: 50, query: "", status: "", total: 0, busy: false };
  const money = value => "NPR " + Number(value || 0).toLocaleString("en-IN");
  const esc = value => String(value ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
  const date = value => value ? new Date(value).toLocaleString() : "—";
  const statusOptions = {
    users: [["passenger","Passengers"],["driver","Drivers"],["admin","Admins"]],
    rides: [["searching","Searching"],["accepted","Accepted"],["arrived","Driver arrived"],["in_progress","In progress"],["declined","Declined"],["completed","Completed"],["cancelled","Cancelled"]],
    applications: [["pending","Pending"],["under_review","Under review"],["action_required","Action required"],["approved","Approved"],["rejected","Rejected"],["suspended","Suspended"]],
    activity: []
  };
  let searchTimer;
  function setError(message) {
    const node = $("adminOpsError"); node.hidden = !message; node.textContent = message || "";
  }
  function renderSummary(s) {
    const u=s.users||{}, r=s.rides||{}, a=s.applications||{};
    $("opsUsers").textContent=Number(u.total||0).toLocaleString();
    $("opsRoles").textContent=(u.passengers||0)+" passengers · "+(u.drivers||0)+" drivers · "+(u.admins||0)+" admins";
    $("opsOnlineDrivers").textContent=Number(s.onlineDrivers||0).toLocaleString();
    $("opsDrivers").textContent=Number(u.drivers||0).toLocaleString()+" registered drivers";
    $("opsActiveRides").textContent=(Number(r.searching||0)+Number(r.active||0)).toLocaleString();
    $("opsRideBreakdown").textContent=(r.searching||0)+" searching · "+(r.accepted||0)+" en route · "+(r.arrived||0)+" arrived · "+(r.in_progress||0)+" in progress · "+(r.cancelled||0)+" cancelled";
    $("opsCompletedRides").textContent=Number(r.completed||0).toLocaleString();
    $("opsFare").textContent=money(s.completedFare)+" completed gross fare";
    $("opsPendingApps").textContent=Number(a.pending||0).toLocaleString();
    $("opsAppBreakdown").textContent=(a.under_review||0)+" reviewing · "+(a.action_required||0)+" need action · "+(a.approved||0)+" approved";
    $("opsCommission").textContent=money(s.commission);
  }
  function setFilters() {
    const select=$("adminOpsStatus"), options=statusOptions[state.section];
    select.innerHTML='<option value="">All roles / statuses</option>'+options.map(([v,l])=>'<option value="'+esc(v)+'">'+esc(l)+'</option>').join("");
    select.value=state.status; select.disabled=options.length===0;
    if(!options.length) select.innerHTML='<option value="">Not applicable</option>';
  }
  function renderRows(rows) {
    const head=$("adminOpsHead"), body=$("adminOpsRows");
    if(state.section==="users") {
      head.innerHTML="<tr><th>Account</th><th>Contact</th><th>Role</th><th>Joined</th></tr>";
      body.innerHTML=rows.length?rows.map(x=>'<tr><td><strong>'+esc(x.name)+'</strong><small>'+esc(x.id)+'</small></td><td>'+esc(x.phone)+'<small>'+esc(x.email||"No email on profile")+'</small></td><td><span class="application-status">'+esc(x.role)+'</span></td><td>'+esc(date(x.created_at))+'</td></tr>').join(""):'<tr><td colspan="4">No matching accounts.</td></tr>';
    } else if(state.section==="rides") {
      head.innerHTML="<tr><th>Ride</th><th>Route</th><th>People</th><th>Status / fare</th><th>Created</th></tr>";
      body.innerHTML=rows.length?rows.map(x=>'<tr><td><strong>'+esc(x.id)+'</strong><small>'+esc(x.vehicle)+' · '+esc(x.payment)+'</small></td><td>'+esc(x.pickup)+'<small>To: '+esc(x.destination)+'</small></td><td>'+esc(x.passenger_phone||"Passenger unavailable")+'<small>Driver: '+esc(x.driver_phone||"Unassigned")+'</small></td><td><span class="application-status">'+esc(x.status)+'</span><small>'+esc(money(x.fare))+(x.rating?' · ★ '+esc(x.rating):"")+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join(""):'<tr><td colspan="5">No matching rides.</td></tr>';
    } else if(state.section==="applications") {
      head.innerHTML="<tr><th>Applicant</th><th>Vehicle</th><th>Application</th><th>Review</th></tr>";
      body.innerHTML=rows.length?rows.map(x=>'<tr><td><strong>'+esc(x.name)+'</strong><small>'+esc(x.phone)+'</small><small>'+esc(x.id)+'</small></td><td>'+esc(x.vehicle)+'<small>'+esc(x.vehicle_number||"No registration")+'</small><small>'+esc([x.vehicle_model,x.vehicle_color].filter(Boolean).join(" · "))+'</small><small>License: '+esc(x.license||"Not provided")+'</small></td><td><span class="application-status status-'+esc(x.status)+'">'+esc(x.status.replaceAll("_"," "))+'</span><small>'+esc(x.subscription_plan||"demo_free")+' · Updated '+esc(date(x.updated_at))+'</small><small>'+esc(x.admin_note||"No admin note")+'</small></td><td><div><button class="secondary-btn" data-app-action="under_review" data-app-id="'+esc(x.id)+'">Review</button> <button class="secondary-btn" data-app-action="approved" data-app-id="'+esc(x.id)+'">Approve</button> <button class="secondary-btn" data-app-action="action_required" data-app-id="'+esc(x.id)+'">Request changes</button> <button class="secondary-btn" data-app-action="rejected" data-app-id="'+esc(x.id)+'">Reject</button></div></td></tr>').join(""):'<tr><td colspan="4">No driver applications found.</td></tr>';
      body.querySelectorAll("[data-app-action]").forEach(button=>button.addEventListener("click",()=>reviewApplication(button.dataset.appId,button.dataset.appAction,button)));
    } else {
      head.innerHTML="<tr><th>Type</th><th>Record</th><th>Action</th><th>Details</th><th>When</th></tr>";
      body.innerHTML=rows.length?rows.map(x=>'<tr><td>'+esc(x.category)+'</td><td>'+esc(x.record_id)+'</td><td><span class="application-status">'+esc(x.action)+'</span></td><td>'+esc(x.note||"—")+'<small>Actor: '+esc(x.actor||"System")+'</small></td><td>'+esc(date(x.created_at))+'</td></tr>').join(""):'<tr><td colspan="5">No activity found.</td></tr>';
    }
  }
  async function reviewApplication(id,status,button) {
    let note="";
    if(["action_required","rejected"].includes(status)) {
      note=window.prompt(status==="rejected"?"Enter the reason for rejection:":"Describe the corrections needed:");
      if(note===null)return;
      note=note.trim();
      if(!note){window.alert("A reason is required for this decision.");return;}
    } else if(status==="under_review") note="Application opened for admin review.";
    else if(status==="approved") note=window.prompt("Optional note for the applicant:")||"";
    button.disabled=true;
    try {
      const response=await fetch("/api/applications/"+encodeURIComponent(id),{method:"PATCH",credentials:"same-origin",headers:{"Content-Type":"application/json","Accept":"application/json"},body:JSON.stringify({status,note})});
      const data=await response.json().catch(()=>({}));
      if(!response.ok)throw new Error(data.error||"Could not update application.");
      await load();
    } catch(error) { window.alert(error.message||"Application review failed."); button.disabled=false; }
  }
  async function load() {
    if(state.busy)return; state.busy=true; setError("");
    $("adminOpsRefresh").disabled=true; $("adminOpsUpdated").textContent="Refreshing…";
    $("adminOpsRows").innerHTML='<tr><td colspan="5">Loading records…</td></tr>';
    try {
      const params=new URLSearchParams({section:state.section,page:String(state.page),limit:String(state.limit),q:state.query,status:state.status});
      const response=await fetch("/api/admin/overview?"+params.toString(),{credentials:"same-origin",headers:{Accept:"application/json"}});
      const data=await response.json().catch(()=>({}));
      if(response.status===401)throw new Error("Your session expired. Sign in again.");
      if(response.status===403)throw new Error("This account is not authorized to view operations data.");
      if(!response.ok)throw new Error(data.error||"Could not load the admin overview.");
      renderSummary(data.summary||{}); renderRows(data.rows||[]);
      state.total=Number(data.total||0);
      $("adminOpsCount").textContent=state.total.toLocaleString()+" records";
      const pages=Math.max(1,Math.ceil(state.total/state.limit));
      $("adminOpsPage").textContent="Page "+state.page+" of "+pages;
      $("adminOpsPrev").disabled=state.page<=1; $("adminOpsNext").disabled=state.page>=pages;
      $("adminOpsUpdated").textContent="Updated "+new Date(data.generatedAt).toLocaleTimeString();
    } catch(error) {
      setError(error.message||"Admin overview failed.");
      $("adminOpsRows").innerHTML='<tr><td colspan="5">Unable to load records.</td></tr>';
      $("adminOpsUpdated").textContent="Data unavailable";
    } finally { state.busy=false; $("adminOpsRefresh").disabled=false; }
  }
  function chooseSection(section) {
    state.section=section; state.page=1; state.status="";
    document.querySelectorAll("[data-ops-section]").forEach(b=>b.classList.toggle("active",b.dataset.opsSection===section));
    setFilters(); load();
  }
  $("adminOpsRefresh").addEventListener("click",load);
  $("adminOpsPrev").addEventListener("click",()=>{state.page=Math.max(1,state.page-1);load();});
  $("adminOpsNext").addEventListener("click",()=>{state.page+=1;load();});
  $("adminOpsStatus").addEventListener("change",e=>{state.status=e.target.value;state.page=1;load();});
  $("adminOpsSearch").addEventListener("input",e=>{state.query=e.target.value.trim();state.page=1;clearTimeout(searchTimer);searchTimer=setTimeout(load,250);});
  document.querySelectorAll("[data-ops-section]").forEach(b=>b.addEventListener("click",()=>chooseSection(b.dataset.opsSection)));
  setFilters();
  window.addEventListener("goride:authenticated",e=>{if(e.detail?.role==="admin")load();});
  if(window.GoRide?.getSession?.()?.role==="admin")load();
})();
