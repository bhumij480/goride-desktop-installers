/* GoRide Local RAG Assistant
 * Retrieval and answer composition run entirely in the browser.
 * No external AI provider, API key, embedding service, or user-data upload.
 */
(() => {
  "use strict";
  const GoRide = window.GoRide;
  if (!GoRide || !document.body) return;

  const knowledge = [
    { id:"booking", title:"Booking a ride", roles:["passenger"], text:"To book a ride, open the Passenger view, enter your pickup and destination, choose Bike, Auto / E-rickshaw, or Car, select a payment method, review the fare estimate, and submit the booking. Your ride appears in ride history and its status updates as a driver accepts it." },
    { id:"ride-status", title:"Ride status and trip stages", roles:["passenger","driver"], text:"A ride moves through searching, accepted, arrived, in progress, and completed. Searching means a driver has not accepted yet. Accepted means a driver has taken the request. Arrived means the driver has reached the pickup. In progress means the trip has started. Completed means the trip has ended." },
    { id:"cancel", title:"Cancelling a ride", roles:["passenger"], text:"A passenger can cancel their own ride before the trip starts. Once a ride is in progress, the passenger cancellation action is not available. If the ride has already started, contact the driver and GoRide support for help." },
    { id:"driver-apply", title:"Applying to become a driver", roles:["driver"], text:"To become a GoRide driver, submit the driver application with your licence, vehicle registration, vehicle type, model, colour, and subscription selection. An administrator must review and approve the application before driver availability can be enabled." },
    { id:"driver-online", title:"Driver availability", roles:["driver"], text:"Only an approved driver can go online and receive ride requests. Keep your availability enabled while you are ready to accept trips. You may need to share location while online or while assigned to an active ride." },
    { id:"driver-trip", title:"Driver ride actions", roles:["driver"], text:"After accepting a ride, use the driver actions in order: mark arrived when you reach the pickup, start the trip when the passenger boards, and complete the trip when you reach the destination. The server checks that the signed-in driver is assigned to that ride." },
    { id:"location", title:"Location sharing and maps", roles:["passenger","driver"], text:"GoRide uses browser location permission for pickup detection and driver location sharing. Location access generally requires HTTPS or localhost. A driver must be approved and online, or assigned to an active ride, to share location. Location sharing can be affected by device permissions, GPS signal, and network connectivity." },
    { id:"fare", title:"Fare estimates and payments", roles:["passenger"], text:"GoRide shows an estimated fare based on the selected vehicle type. The estimate is not a guaranteed final fare. Payment options currently include Cash and Digital payment selection; online payment processing is not connected in the current prototype." },
    { id:"rating", title:"Rating a completed ride", roles:["passenger"], text:"After a ride is completed, the passenger can submit a rating from the ride history. Ratings are associated with the ride and saved by the GoRide server. Only the passenger who booked the ride can rate it." },
    { id:"chat", title:"Ride chat", roles:["passenger","driver"], text:"Ride chat is available to the passenger who booked the ride and the driver assigned to it. Other users cannot access that ride's conversation." },
    { id:"account", title:"Sign-in and email verification", roles:["passenger","driver"], text:"GoRide accounts use email and password authentication. When email verification is required, enter the one-time verification code sent to your email address. If a code does not arrive, check spam and use the resend option when its cooldown ends." },
    { id:"privacy", title:"Privacy and account security", roles:["passenger","driver"], text:"Do not share your password or one-time verification code. GoRide uses signed-in account permissions to restrict ride actions. Passenger and driver access is separate from the administrator portal." },
    { id:"pickup", title:"Pickup point and place names", roles:["passenger","driver"], text:"Type a landmark or area and GoRide matches it to a known place, such as Biratnagar, Itahari, the airport or a college gate. Check the suggested pickup point before confirming, because two places can share a name." },
    { id:"eta", title:"Arrival time estimates", roles:["passenger","driver"], text:"The arrival estimate uses the distance between pickup and destination, the vehicle type and the time of day. Traffic in the morning and between 5pm and 7pm makes a trip longer, and the estimate is not a guarantee." },
    { id: "safety", title: "Safety during a trip", roles: ["passenger", "driver"], text: "Check the driver and vehicle details before boarding. Share trip progress with someone you trust. If you feel unsafe, contact local emergency services directly. The shared link does not alert emergency services." },
    { id: "trip-pin", title: "Pickup PIN verification", roles: ["passenger", "driver"], text: "Choose Verify pickup with a PIN before requesting a ride. When the driver marks arrival the passenger sees four digits. Check the driver and plate, then give the pickup PIN in person. Keep sign-in codes private. After five failed attempts the passenger can tap Get a new PIN." },
    { id: "share", title: "Share trip progress link", roles: ["passenger"], text: "After a driver accepts, tap Share trip, then Create link. Send it to a trusted contact. Manage sharing lets you stop access. The link shows the stage, vehicle type and rough remaining distance. It expires within two hours." },
    { id: "quiet", title: "Quiet ride and chat preferences", roles: ["passenger", "driver"], text: "Open Ride preferences before booking to request a quiet ride or written pickup messages. Only the assigned driver receives these requests. Quick replies prepare an editable pickup message in Nepali and English. Tap Send when ready." },
    { id:"fraud", title:"Fraud review for an account", roles:["passenger","driver"], text:"Repeated cancellations, refusing most assigned rides, zero-fare completions or rating bursts can trigger a review. A review is not a penalty; support checks the trip records before any action is taken." },
    { id:"earnings", title:"Driver earnings coach", roles:["driver"], text:"The earnings coach summarises your completed trips, best hours and best pickup areas, and projects next week from your recent trend. It uses only your own completed rides." },
    { id:"documents", title:"Driver document checks", roles:["driver"], text:"A driver application needs a licence number, a vehicle number plate, the vehicle model and colour, and an optional payment QR image. GoRide checks these formats before an administrator reviews the application." }
  ];

  // Normalize once, expand common GoRide terms, and cache the static corpus index.
  const STOP = new Set(["the","and","for","you","your","are","can","how","what","when","where","with","from","that","this","does","into","have","has","not","get","use","its","a","an","to","of","in","on","is","it","my","me","i","do","does","please","could","would","should"]);
  const SYNONYMS = {
    ride:["trip","journey","booking"], trip:["ride","journey"],
    book:["booking","request"], booking:["book","request"],
    cancel:["cancellation","abort"], cancelled:["cancel","cancellation"],
    driver:["captain","rider"], passenger:["customer","rider"],
    otp:["code","verification"], code:["otp","verification"],
    verify:["verification","otp"], verified:["verification"],
    arrived:["arrival","reached"], start:["started","begin"],
    complete:["completed","finish"], fare:["price","cost","payment"],
    gps:["location","map"], location:["gps","tracking"],
    online:["available","availability"], available:["online","availability"],
    rate:["rating","review"], rating:["rate","review"],
    chat:["message","conversation"], messages:["chat","conversation"],
    pickup:["pick-up","landmark","meeting"], landmark:["pickup","place"],
    eta:["arrival","estimate","timing"], estimate:["eta","arrival"],
    safety:["unsafe","danger","harassment"], unsafe:["safety"],
    fraud:["fake","cheat","abuse","review"], earning:["income","payout","money"],
    earnings:["income","payout","money"], document:["licence","license","plate","qr"],
    licence:["license","document"], matching:["assign","offer","nearby"]
  };
  // Trim common English suffixes so accept / accepts / accepted share one term.
  const stem = word => {
    if (word.length <= 3) return word;
    let stemmed = word;
    if (stemmed.endsWith("ies") && stemmed.length > 4) stemmed = stemmed.slice(0,-3) + "y";
    else if (stemmed.endsWith("es") && stemmed.length > 4) stemmed = stemmed.slice(0,-2);
    else if (stemmed.endsWith("s") && !stemmed.endsWith("ss")) stemmed = stemmed.slice(0,-1);
    if (stemmed.endsWith("ing") && stemmed.length > 5) stemmed = stemmed.slice(0,-3);
    else if (stemmed.endsWith("ed") && stemmed.length > 4) stemmed = stemmed.slice(0,-2);
    if (stemmed.length > 3 && stemmed.at(-1) === stemmed.at(-2)) stemmed = stemmed.slice(0,-1);
    return stemmed;
  };
  const tokenize = value => String(value || "").toLowerCase()
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9\s-]/g, " ").split(/\s+/)
    .map(word => word.replace(/-+$/,""))
    .filter(word => word.length > 1 && !STOP.has(word))
    .map(stem)
    .filter(word => word.length > 1);
  const expandQuery = value => {
    const weights = new Map();
    for (const token of tokenize(value)) {
      weights.set(token, Math.max(weights.get(token) || 0, 1));
      for (const synonym of (SYNONYMS[token] || [])) {
        const target = stem(synonym);
        weights.set(target, Math.max(weights.get(target) || 0, 0.48));
      }
    }
    return weights;
  };
  function indexDocument(doc) {
    const titleTokens = tokenize(doc.title);
    const bodyTokens = tokenize(doc.text);
    const titleTerms = new Set(titleTokens);
    const allTerms = new Set(titleTokens.concat(bodyTokens));
    const titleFrequency = new Map();
    const bodyFrequency = new Map();
    for (const term of titleTokens) titleFrequency.set(term,(titleFrequency.get(term)||0)+1);
    for (const term of bodyTokens) bodyFrequency.set(term,(bodyFrequency.get(term)||0)+1);
    return { doc, titleTerms, allTerms, titleFrequency, bodyFrequency, length:titleTokens.length + bodyTokens.length };
  }
  // Tokenize and count the built-in help corpus once, not on every user query.
  const staticIndex = knowledge.map(indexDocument);

  function retrieve(question, role, extraDocs = []) {
    const query = expandQuery(question);
    if (!query.size) return [];
    const base = staticIndex.filter(item => !role || item.doc.roles.includes(role));
    const dynamic = extraDocs.map(indexDocument);
    const corpus = base.concat(dynamic);
    const count = corpus.length;
    const avgLength = corpus.reduce((sum,item) => sum + item.length,0) / Math.max(count,1);
    const documentFrequency = new Map();
    for (const [term] of query) {
      let frequency = 0;
      for (const item of corpus) if (item.allTerms.has(term)) frequency++;
      documentFrequency.set(term,frequency);
    }
    const normalizedQuestion = tokenize(question).join(" ");
    const scored = corpus.map(item => {
      const length = item.length;
      let score = 0;
      for (const [term, queryWeight] of query) {
        const titleTf = item.titleFrequency.get(term) || 0;
        const bodyTf = item.bodyFrequency.get(term) || 0;
        if (!titleTf && !bodyTf) continue;
        const df = documentFrequency.get(term) || 0;
        const idf = Math.log(1 + (count - df + 0.5) / (df + 0.5));
        const tf = titleTf * 2.8 + bodyTf;
        const denominator = tf + 1.2 * (0.25 + 0.75 * length / Math.max(avgLength,1));
        score += queryWeight * idf * (tf * 2.2) / denominator;
      }
      const titleMatch = Array.from(query.keys()).some(term =>
        item.titleTerms.has(term) || Array.from(item.titleTerms).some(word => word.startsWith(term) || term.startsWith(word)));
      if (titleMatch) score *= 1.35;
      const searchable = tokenize(item.doc.title + " " + item.doc.text).join(" ");
      if (normalizedQuestion.length > 4 && searchable.includes(normalizedQuestion)) score += 2;
      return { ...item.doc, score };
    });
    return scored.filter(doc => doc.score > 0.12)
      .sort((a,b) => b.score - a.score)
      .slice(0,3);
  }

  function personalRideDocs() {
    const user = GoRide.getSession();
    if (!user) return [];
    const state = GoRide.state();
    const rides = (state.rides || []).slice(0,8);
    return rides.map(ride => ({
      id:"my-ride-" + ride.id,
      title:"Your ride status " + ride.id,
      roles:[user.role],
      text:"Your ride status is " + String(ride.status || "unknown").replaceAll("_"," ") +
        ". Pickup: " + (ride.pickup || "not available") +
        ". Destination: " + (ride.destination || "not available") +
        ". " + (ride.driverName ? "Driver: " + ride.driverName + ". " : "") +
        (ride.status === "searching" ? "A driver has not accepted this ride yet." :
         ride.status === "accepted" ? "A driver has accepted this ride." :
         ride.status === "arrived" ? "The driver has marked arrived." :
         ride.status === "in_progress" ? "The trip is currently in progress." :
         ride.status === "completed" ? "The trip is completed." : "")
    }));
  }

  function answer(question) {
    const user = GoRide.getSession();
    const role = user?.role || null;
    const docs = retrieve(question, role, personalRideDocs());
    if (!docs.length || docs[0].score < 0.12) {
      return {
        text:"I couldn't find a reliable answer in GoRide's help information. Try asking about booking, ride stages, cancellation, driver applications, location sharing, fares, ratings, or verification.",
        sources:[]
      };
    }
    const best = docs[0];
    const supporting = docs.filter(doc => doc.score >= Math.max(0.12, best.score * 0.32));
    const unique = [...new Set(supporting.map(doc => doc.text))];
    return {
      text: unique.slice(0,2).join("\n\n"),
      sources: supporting.map(doc => doc.title),
      confidence: best.score >= 4 ? "strong match" : "related help"
    };
  }

  const launcher = document.createElement("button");
  launcher.type = "button";
  launcher.className = "goride-rag-launcher";
  launcher.textContent = "GoRide Help";
  launcher.setAttribute("aria-expanded","false");
  launcher.setAttribute("aria-controls","gorideRagPanel");

  const panel = document.createElement("section");
  panel.id = "gorideRagPanel";
  panel.className = "goride-rag-panel";
  panel.setAttribute("aria-label","GoRide local help assistant");
  panel.innerHTML = `
    <div class="goride-rag-head"><div><strong>GoRide Help Assistant</strong><small>Local knowledge search · no AI API</small></div><button type="button" class="goride-rag-close" aria-label="Close help">×</button></div>
    <div class="goride-rag-body">
      <p class="goride-rag-intro">Ask a GoRide question. Answers are retrieved from the built-in help library and your own ride list on this device.</p>
      <div class="goride-rag-prompts">
        <button type="button" data-question="What are the ride stages?">Ride stages</button>
        <button type="button" data-question="How do I become a driver?">Driver application</button>
        <button type="button" data-question="How do I cancel my ride?">Cancel a ride</button>
      </div>
      <div class="goride-rag-messages" aria-live="polite"><div class="goride-rag-message">Hello! I can help with GoRide booking, driver steps, ride status, verification, fares, and ratings.</div></div>
    </div>
    <form class="goride-rag-form"><input name="question" maxlength="240" autocomplete="off" placeholder="Ask about GoRide…" aria-label="Ask a GoRide question" required><button type="submit">Ask</button></form>
    <div class="goride-rag-note">Answers use local retrieval and are not generated by a large language model.</div>`;
  document.body.append(launcher,panel);

  const messages = panel.querySelector(".goride-rag-messages");
  const input = panel.querySelector('input[name="question"]');
  function addMessage(text, kind, sources) {
    const item = document.createElement("div");
    item.className = "goride-rag-message" + (kind ? " " + kind : "");
    item.textContent = text;
    if (sources?.length) {
      const cite = document.createElement("small");
      cite.className = "goride-rag-sources";
      cite.textContent = "Sources: " + sources.join(" · ");
      item.append(cite);
    }
    messages.append(item);
    messages.scrollTop = messages.scrollHeight;
  }
  function ask(question) {
    const clean = String(question || "").trim().slice(0,240);
    if (!clean) return;
    addMessage(clean,"user");
    const result = answer(clean);
    addMessage(result.text,"",result.sources);
    input.value = "";
  }
  launcher.addEventListener("click",() => {
    const open = panel.classList.toggle("open");
    launcher.setAttribute("aria-expanded",String(open));
    if (open) input.focus();
  });
  panel.querySelector(".goride-rag-close").addEventListener("click",() => {
    panel.classList.remove("open"); launcher.setAttribute("aria-expanded","false");
  });
  panel.querySelectorAll("[data-question]").forEach(button =>
    button.addEventListener("click",() => ask(button.dataset.question)));
  panel.querySelector("form").addEventListener("submit",event => {
    event.preventDefault(); ask(input.value);
  });

  window.GoRideLocalRAG = { answer, retrieve, knowledge };
})();
