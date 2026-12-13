/* Support assistant: local retrieval over the help corpus, no external calls.
 * Mirrors the browser assistant (public/local-rag-assistant.js) for API clients. */

const CORPUS = [
  { id: "booking", title: "Booking a ride", roles: ["passenger"], text: "Open the Passenger view, enter pickup and destination, choose Bike, Auto / E-rickshaw or Car, pick a payment method, review the fare and submit. The ride then moves through searching, accepted, arrived, in progress and completed." },
  { id: "pickup", title: "Pickup point help", roles: ["passenger", "driver"], text: "Type a landmark or area and GoRide matches it to a known place, such as Biratnagar, Itahari, the airport or a college gate. Check the suggested point before confirming, because two places can share a name." },
  { id: "eta", title: "Arrival time estimates", roles: ["passenger", "driver"], text: "The arrival estimate uses the distance between pickup and destination, the vehicle type and the time of day. Traffic at 9am and 5-7pm makes trips longer, and the estimate is not a guarantee." },
  { id: "safety", title: "Safety during a trip", roles: ["passenger", "driver"], text: "Check the driver and vehicle details before boarding. Share trip progress with someone you trust. If you feel unsafe, contact local emergency services directly. The shared link does not alert emergency services." },
  { id: "trip-pin", title: "Pickup PIN verification", roles: ["passenger", "driver"], text: "Choose Verify pickup with a PIN before requesting a ride. When the driver marks arrival the passenger sees four digits. Check the driver and plate, then give the pickup PIN in person. Keep sign-in codes private. After five failed attempts the passenger can tap Get a new PIN." },
  { id: "share", title: "Share trip progress link", roles: ["passenger"], text: "After a driver accepts, tap Share trip, then Create link. Send it to a trusted contact. Manage sharing lets you stop access. The link shows the stage, vehicle type and rough remaining distance. It expires within two hours." },
  { id: "quiet", title: "Quiet ride and chat preferences", roles: ["passenger", "driver"], text: "Open Ride preferences before booking to request a quiet ride or written pickup messages. Only the assigned driver receives these requests. Quick replies prepare an editable pickup message in Nepali and English. Tap Send when ready." },
  { id: "fraud", title: "Fraud and account review", roles: ["passenger", "driver"], text: "Repeated cancellations, refusing most assigned rides, zero-fare completions or rating bursts can trigger a review. A review is not a penalty; support checks the trip records before any action." },
  { id: "earnings", title: "Driver earnings coach", roles: ["driver"], text: "The earnings coach summarises completed trips, your best hours and best pickup areas, and projects next week from your recent trend. It uses only your own completed rides." },
  { id: "documents", title: "Driver document check", roles: ["driver"], text: "A driver application needs a licence number, a number plate, vehicle model and colour, and an optional payment QR image. GoRide checks the formats before an administrator reviews the application." },
  { id: "matching", title: "How drivers are matched", roles: ["passenger", "driver"], text: "A request is offered to nearby approved and online drivers with no active ride. Distance, rating, vehicle type and how recently the driver shared location decide the order." },
  { id: "cancel", title: "Cancelling a ride", roles: ["passenger"], text: "A passenger can cancel before the trip starts. Once the trip is in progress the cancel action is unavailable; contact the driver and support." },
  { id: "account", title: "Sign-in and verification", roles: ["passenger", "driver"], text: "Accounts use email and password. Enter the one-time verification code sent to your email. Check spam and use resend after the cooldown." }
];

const STOP = new Set(["the","and","for","you","your","are","can","how","what","when","where","with","from","that","this","does","into","have","has","not","get","use","its","a","an","to","of","in","on","is","it","my","me","i","do","please"]);

const SYNONYMS = {
  ride: ["trip", "booking"], trip: ["ride"], book: ["booking"], booking: ["book"],
  cancel: ["cancellation"], otp: ["code", "verification"], code: ["otp"],
  driver: ["captain"], gps: ["location"], location: ["gps"], eta: ["arrival", "time"],
  fare: ["price", "cost"], payment: ["pay"], fraud: ["fake", "cheat", "abuse"],
  safety: ["unsafe", "danger", "harass"], earning: ["income", "pay", "money"],
  document: ["licence", "license", "plate", "qr"], matching: ["assign", "offer", "nearby"]
};

function tokenize(value) {
  return String(value || "").toLowerCase().normalize("NFKD")
    .replace(/[^a-z0-9\s]/g, " ").split(/\s+/)
    .filter(word => word.length > 1 && !STOP.has(word));
}

function expand(question) {
  const weights = new Map();
  for (const token of tokenize(question)) {
    weights.set(token, 1);
    for (const synonym of SYNONYMS[token] || []) weights.set(synonym, Math.max(weights.get(synonym) || 0, 0.5));
  }
  return weights;
}

function retrieve(question, role, limit = 3) {
  const query = expand(question);
  if (!query.size) return [];
  const docs = CORPUS.filter(doc => !role || doc.roles.includes(role));
  const scored = docs.map(doc => {
    const titleTokens = tokenize(doc.title);
    const bodyTokens = tokenize(doc.text);
    let score = 0;
    for (const [term, weight] of query) {
      const inTitle = titleTokens.includes(term);
      const inBody = bodyTokens.filter(token => token === term).length;
      if (inTitle) score += 3 * weight;
      if (inBody) score += weight * (1 + Math.min(1, inBody / 4));
    }
    if (tokenize(question).join(" ").length > 4 && tokenize(doc.title + " " + doc.text).join(" ").includes(tokenize(question).join(" "))) {
      score += 2;
    }
    return { ...doc, score };
  });
  return scored.filter(doc => doc.score > 0.4).sort((a, b) => b.score - a.score).slice(0, limit);
}

function answer(question, role) {
  const docs = retrieve(question, role);
  if (!docs.length) {
    return {
      text: "I could not find that in GoRide help. Try asking about booking, pickup points, arrival time, safety, fraud review, earnings or documents.",
      sources: []
    };
  }
  return {
    text: docs[0].text,
    sources: docs.map(doc => doc.title),
    confidence: docs[0].score >= 5 ? "strong match" : "related help"
  };
}

module.exports = { CORPUS, tokenize, expand, retrieve, answer };
