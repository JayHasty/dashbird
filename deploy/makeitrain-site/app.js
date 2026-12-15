const RATES = [
  { cents: 100, label: "$1", open: "$270" },
  { cents: 500, label: "$5", open: "$810" },
  { cents: 1000, label: "$10", open: "$2,160" },
];

const GUN_CODE = "GUN-1042";
const NECK_CODE = "NECK-2088";

const state = load();
if (state.step === "welcome") state.step = "role";
state.draft = {};
state.error = "";

const app = document.querySelector("#app");

function load() {
  try {
    const raw = sessionStorage.getItem("makeitrain");
    if (raw) return JSON.parse(raw);
  } catch (_) {}
  return blank();
}

function blank() {
  return {
    view: "setup",
    step: "role",
    role: "",
    name: "",
    phone: "",
    toy: "",
    rate: 500,
    consent: false,
    cardLast4: "",
    payout: {
      holder: "",
      bank: "",
      type: "checking",
      routingLast4: "",
      accountLast4: "",
    },
    draft: {},
    error: "",
    scanning: false,
  };
}

function save() {
  const { draft, error, scanning, ...rest } = state;
  sessionStorage.setItem("makeitrain", JSON.stringify(rest));
}

function esc(value) {
  return String(value ?? "").replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function digits(value) {
  return String(value ?? "").replace(/\D/g, "");
}

function luhn(num) {
  let sum = 0;
  let alt = false;
  for (let i = num.length - 1; i >= 0; i -= 1) {
    let n = Number(num[i]);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function aba(routing) {
  if (!/^\d{9}$/.test(routing) || routing === "000000000") return false;
  const d = [...routing].map(Number);
  const sum = 3 * (d[0] + d[3] + d[6]) + 7 * (d[1] + d[4] + d[7]) + (d[2] + d[5] + d[8]);
  return sum % 10 === 0;
}

function toyKind(code) {
  const c = code.trim().toUpperCase();
  if (c.startsWith("GUN")) return "gun";
  if (c.startsWith("NECK")) return "necklace";
  return "";
}

function rateInfo() {
  return RATES.find((rate) => rate.cents === state.rate) || RATES[1];
}

function go(step) {
  state.step = step;
  state.error = "";
  state.scanning = false;
  stopCamera();
  save();
  render();
}

function render() {
  app.innerHTML = state.view === "parts" ? partsView() : setupView();
  bind();
  const heading = app.querySelector("h1");
  if (heading) heading.focus();
}

function topBar(back) {
  return `
    <header class="top">
      ${back ? `<button type="button" data-back>${esc(back)}</button>` : `<span></span>`}
      <p class="brand">Make It Rain</p>
      <button type="button" data-parts>${state.view === "parts" ? "Setup" : "Parts"}</button>
    </header>
  `;
}

function setupView() {
  const steps = ["role", "you", "toy", "money", "ready"];
  const index = steps.indexOf(state.step);
  const progress = index >= 0 && index < steps.length - 1
    ? `<p class="step">Step ${index + 1} of 4</p>`
    : "";
  return `${topBar(index > 0 ? "Back" : "")}
    <main class="stack">
      ${progress}
      ${bodyFor(state.step)}
    </main>`;
}

function bodyFor(step) {
  if (step === "role") return role();
  if (step === "you") return you();
  if (step === "toy") return toy();
  if (step === "money") return state.role === "performer" ? payout() : card();
  return ready();
}

function role() {
  return `
    <h1 tabindex="-1">Audience or performer?</h1>
    <button class="choice" type="button" data-role="audience">
      <strong>Audience</strong>
      <span>Bind a gun. Put a card on file. Pick the notch rate for the night.</span>
    </button>
    <button class="choice" type="button" data-role="performer">
      <strong>Performer</strong>
      <span>Bind a necklace. Add the account that should receive the tips.</span>
    </button>
    <p class="note">This is a demo on your phone. Card and bank numbers are not sent to a bank. Only the last four digits stay in this browser.</p>
  `;
}

function you() {
  return `
    <h1 tabindex="-1">Your name and phone</h1>
    <p class="lede">The phone is how a receipt, a lost toy, or a payout question reaches you.</p>
    <label>Name
      <input id="name" autocomplete="name" value="${esc(state.name)}" placeholder="Name on the account">
    </label>
    <label>Mobile
      <input id="phone" inputmode="tel" autocomplete="tel" value="${esc(state.phone)}" placeholder="(555) 555-0100">
    </label>
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
    <button class="primary" type="button" data-save-you>Continue</button>
  `;
}

function toy() {
  const noun = state.role === "performer" ? "necklace" : "gun";
  const sample = state.role === "performer" ? NECK_CODE : GUN_CODE;
  return `
    <h1 tabindex="-1">Register the ${noun}</h1>
    <p class="lede">Scan the QR on the ${noun}, or type the code printed under it. That QR is now this account's toy.</p>
    <label>Toy code
      <input id="toy" autocapitalize="characters" value="${esc(state.toy)}" placeholder="${sample}">
    </label>
    <div class="chips">
      <button class="chip" type="button" data-fill-toy="${sample}">Use ${sample}</button>
      <button class="chip" type="button" data-scan>Scan QR</button>
    </div>
    <video class="preview" id="preview" hidden playsinline></video>
    <p class="hint" id="scan-status"></p>
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
    <button class="primary" type="button" data-save-toy>Bind this toy</button>
  `;
}

function card() {
  const rate = rateInfo();
  const buttons = RATES.map((item) => `
    <button class="choice" type="button" data-rate="${item.cents}" aria-pressed="${state.rate === item.cents}">
      <strong>${item.label} a notch</strong>
      <span>Door opens the card for ${item.open}. Close captures only what the gun sends, plus 8%.</span>
    </button>
  `).join("");
  return `
    <h1 tabindex="-1">Card on file</h1>
    <p class="lede">The rate stays locked all night. At the door this card is opened for the amount below and left open until close.</p>
    <div class="banner">Practice only. Try 4242 4242 4242 4242, any future date, any 3 digits. Nothing is charged.</div>
    ${buttons}
    <label>Name on card
      <input id="card-name" autocomplete="cc-name" value="${esc(state.draft.cardName || state.name)}">
    </label>
    <label>Card number
      <input id="card-number" inputmode="numeric" autocomplete="cc-number" placeholder="4242 4242 4242 4242" value="${esc(state.draft.cardNumber || "")}">
    </label>
    <div class="row2">
      <label>Expiry
        <input id="card-exp" inputmode="numeric" autocomplete="cc-exp" placeholder="MM/YY" value="${esc(state.draft.cardExp || "")}">
      </label>
      <label>Security code
        <input id="card-cvc" inputmode="numeric" autocomplete="cc-csc" placeholder="123" value="${esc(state.draft.cardCvc || "")}">
      </label>
    </div>
    <label>ZIP
      <input id="card-zip" inputmode="numeric" autocomplete="postal-code" placeholder="94111" value="${esc(state.draft.cardZip || "")}">
    </label>
    <label class="check">
      <input id="consent" type="checkbox" ${state.consent ? "checked" : ""}>
      <span>Make It Rain LLC may open this card for ${rate.open} at the door and, at close, capture what ${esc(state.toy || "the gun")} sent plus an 8% fee.</span>
    </label>
    ${state.cardLast4 ? `<p class="note">A card ending ${esc(state.cardLast4)} is already on this account. Entering a new one replaces it.</p>` : ""}
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
    <button class="primary" type="button" data-save-card>Save card and rate</button>
  `;
}

function payout() {
  const p = state.payout;
  return `
    <h1 tabindex="-1">Where tips go</h1>
    <p class="lede">After close, Make It Rain LLC pays this account from the night's books. A live payout also needs an identity check. This demo does not collect a tax id.</p>
    <div class="banner">Practice only. The full account number is not kept, even in this browser.</div>
    <label>Name on the account
      <input id="holder" autocomplete="name" value="${esc(state.draft.holder || p.holder || state.name)}">
    </label>
    <label>Bank
      <input id="bank" value="${esc(state.draft.bank || p.bank)}" placeholder="Bank name">
    </label>
    <label>Type
      <select id="acct-type">
        <option value="checking" ${p.type === "checking" ? "selected" : ""}>Checking</option>
        <option value="savings" ${p.type === "savings" ? "selected" : ""}>Savings</option>
      </select>
    </label>
    <label>Routing number
      <input id="routing" inputmode="numeric" placeholder="9 digits" value="${esc(state.draft.routing || "")}">
    </label>
    <label>Account number
      <input id="acct" inputmode="numeric" value="${esc(state.draft.account || "")}">
    </label>
    <label>Confirm account number
      <input id="acct2" inputmode="numeric" value="${esc(state.draft.account2 || "")}">
    </label>
    ${p.accountLast4 ? `<p class="note">Account ending ${esc(p.accountLast4)} is already saved. Entering a new one replaces it.</p>` : ""}
    ${state.error ? `<p class="error">${esc(state.error)}</p>` : ""}
    <button class="primary" type="button" data-save-payout>Save payout account</button>
  `;
}

function ready() {
  const audience = state.role === "audience";
  const rate = rateInfo();
  const rows = [
    ["Role", audience ? "Audience" : "Performer"],
    ["Name", state.name],
    ["Phone", state.phone],
    ["Toy", state.toy],
  ];
  if (audience) {
    rows.push(["Notch", `${rate.label} all night`]);
    rows.push(["Door opens", rate.open]);
    rows.push(["Card", state.cardLast4 ? `•••• ${state.cardLast4}` : ""]);
  } else {
    rows.push(["Pays to", `${state.payout.bank} ${state.payout.type}`]);
    rows.push(["Account", state.payout.accountLast4 ? `•••• ${state.payout.accountLast4}` : ""]);
  }
  const list = rows.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join("");
  return `
    <h1 tabindex="-1">This account is ready</h1>
    <p class="lede">${audience
      ? "At the door, swipe the card on file. The tab stays open. Docking the gun, or the end of the night, closes it for the total the wheel sent."
      : "When this necklace is on, any gun in the room can pay it. No one has to pair with you."}</p>
    <dl class="summary">${list}</dl>
    <div class="note">
      <strong>Still to decide before a real night</strong>
      <ul>
        ${audience ? `
          <li>The door reader should open this card, so the hold is card-present. The number typed here is the demo.</li>
          <li>Revoke a lost gun before someone else spends the open tab.</li>
          <li>The notch rate stays locked. A different rate is a new night.</li>
        ` : `
          <li>A live payout needs a name match and a tax form. The bank fields here are the destination.</li>
          <li>Revoke a lost necklace so a found beacon stops collecting.</li>
          <li>No guest pairs with you. On stage, with this necklace, is enough.</li>
        `}
        <li>One live toy per account. Scanning again replaces the binding.</li>
      </ul>
    </div>
    <div class="actions">
      <button class="secondary" type="button" data-revoke>Revoke this toy</button>
      <button class="secondary" type="button" data-restart>Start another account</button>
    </div>
  `;
}

function partsView() {
  return `${topBar("")}
    <main class="parts">
      <h1 tabindex="-1">Prototype parts</h1>
      <p class="lede">One gun, two necklaces, one gateway. The shell is the design team's choice. Leave a tunnel for the infrared tube, a window for the lamp, a pocket for the cell, and a slot for the wheel.</p>
      ${partList("Gun × 1", GUN)}
      ${partList("Necklace × 2", NECK)}
      ${partList("Gateway × 1", GATE)}
      ${partList("Bench", BENCH)}
      <section class="part">
        <h2>Shells</h2>
        <p class="lede">Free files, any printable object. Search blaster, ray gun, or pendant, then modify it.</p>
        <ul>
          <li><span><a href="https://www.printables.com/" target="_blank" rel="noopener">Printables</a></span><b>link</b></li>
          <li><span><a href="https://www.thingiverse.com/" target="_blank" rel="noopener">Thingiverse</a></span><b>link</b></li>
        </ul>
      </section>
      <section class="part">
        <h2>Three shifts on one charge</h2>
        <p class="lede">Each shift is 5 hours: 1 hard, 1 medium, 3 just on. The cell has to cover that three times, using about 80% of its label so it is not run to empty.</p>
        <table class="math">
          <thead>
            <tr><th></th><th>Gun</th><th>Necklace</th></tr>
          </thead>
          <tbody>
            <tr><td>Hard hour</td><td>200 mA</td><td>140 mA</td></tr>
            <tr><td>Medium hour</td><td>100 mA</td><td>60 mA</td></tr>
            <tr><td>On, 3 hours</td><td>70 mA</td><td>30 mA</td></tr>
            <tr><td>One shift</td><td>510 mAh</td><td>290 mAh</td></tr>
            <tr><td>Three shifts</td><td>1,530 mAh</td><td>870 mAh</td></tr>
            <tr><td>Cell on the list</td><td>3,000 mAh</td><td>2,000 mAh</td></tr>
            <tr><td>About 80% of that cell</td><td>2,400 mAh</td><td>1,600 mAh</td></tr>
          </tbody>
        </table>
        <p class="note">Gun numbers assume an ESP32-S3 dev board, which idles higher than a bare module. Necklace numbers assume a small ESP32-C3. If the idle hour is sloppier, around 80 mA on the gun and 50 mA on the necklace, three shifts are still inside those cells. A later custom board can shrink them.</p>
      </section>
    </main>`;
}

const GUN = [
  ["ESP32-S3 dev board", "1", "Wheel, infrared decode, lamp, radio"],
  ["Detent encoder with a push switch, EC11 style", "1", "One notch, one sequence. The click is unused."],
  ["38 kHz infrared receiver, TSOP38238", "2", "One in the tube, one spare"],
  ["RGB LED, or one WS2812B", "1", "The gun's own climb"],
  ["Protected 18650, 3000 mAh, and a holder", "1", "Three shifts with margin"],
  ["USB-C LiPo charger board with protection", "1", "Charge the cell. Switch the pack to the board."],
  ["Slide switch", "1", "Pack disconnect"],
];

const NECK = [
  ["Small ESP32-C3 board, XIAO or SuperMini class", "2", "Beacon and heat frames"],
  ["940 nm infrared LED, 5 mm", "4", "Two per necklace, front and back"],
  ["2N7000 MOSFET", "2", "Pulses the LEDs at 38 kHz"],
  ["33 ohm resistor", "4", "Limits each LED pulse"],
  ["WS2812B", "2", "Chest lamp"],
  ["2000 mAh LiPo pouch with a protection PCB and JST", "2", "Three shifts, flat enough to wear"],
  ["USB-C charger board", "2", "One per pack"],
  ["Slide switch", "2", "Pack disconnect"],
];

const GATE = [
  ["Any ESP32 dev board", "1", "Ceiling receiver for the gun's bursts"],
  ["USB cable to a laptop", "1", "The laptop is the edge computer for the prototype"],
];

const BENCH = [
  ["Dupont wires and a small breadboard", "1 set", "Before the parts move into the print"],
  ["Black heat-shrink or a short tube", "1", "Narrows the gun's infrared view"],
  ["Header pins, 22 AWG wire, heat-shrink", "1 set", "Connections that survive a pocket"],
];

function partList(title, rows) {
  const items = rows.map(([name, qty, why]) =>
    `<li><span><b>${esc(qty)}</b> ${esc(name)}. ${esc(why)}</span></li>`
  ).join("");
  return `<section class="part"><h2>${esc(title)}</h2><ul>${items}</ul></section>`;
}

function bind() {
  const back = app.querySelector("[data-back]");
  if (back) back.addEventListener("click", onBack);
  const parts = app.querySelector("[data-parts]");
  if (parts) {
    parts.addEventListener("click", () => {
      state.view = state.view === "parts" ? "setup" : "parts";
      stopCamera();
      render();
    });
  }
  app.querySelectorAll("[data-role]").forEach((button) => {
    button.addEventListener("click", () => {
      state.role = button.dataset.role;
      state.error = "";
      save();
      go("you");
    });
  });
  app.querySelector("[data-save-you]")?.addEventListener("click", saveYou);
  app.querySelector("[data-save-toy]")?.addEventListener("click", saveToy);
  app.querySelector("[data-fill-toy]")?.addEventListener("click", (event) => {
    const input = document.querySelector("#toy");
    input.value = event.currentTarget.dataset.fillToy;
    state.toy = input.value;
  });
  app.querySelector("[data-scan]")?.addEventListener("click", startScan);
  app.querySelectorAll("[data-rate]").forEach((button) => {
    button.addEventListener("click", () => {
      rememberCardDraft();
      state.rate = Number(button.dataset.rate);
      save();
      render();
    });
  });
  app.querySelector("[data-save-card]")?.addEventListener("click", saveCard);
  app.querySelector("[data-save-payout]")?.addEventListener("click", savePayout);
  app.querySelector("[data-revoke]")?.addEventListener("click", () => {
    state.toy = "";
    save();
    go("toy");
  });
  app.querySelector("[data-restart]")?.addEventListener("click", () => {
    Object.assign(state, blank());
    sessionStorage.removeItem("makeitrain");
    render();
  });
}

function onBack() {
  const order = ["role", "you", "toy", "money", "ready"];
  const index = order.indexOf(state.step);
  if (index > 0) go(order[index - 1]);
}

function saveYou() {
  state.name = value("#name").trim();
  state.phone = value("#phone").trim();
  if (state.name.length < 2) return fail("Enter the name for this account.");
  if (digits(state.phone).length < 10) return fail("Enter a mobile number with at least 10 digits.");
  save();
  go("toy");
}

function saveToy() {
  const code = value("#toy").trim().toUpperCase();
  if (code.length < 4) return fail("Enter the code under the QR, or scan it.");
  const kind = toyKind(code);
  if (state.role === "audience" && kind === "necklace") {
    return fail("That code is a necklace. An audience account binds a gun.");
  }
  if (state.role === "performer" && kind === "gun") {
    return fail("That code is a gun. A performer account binds a necklace.");
  }
  state.toy = code;
  save();
  go("money");
}

function saveCard() {
  rememberCardDraft();
  const number = digits(state.draft.cardNumber);
  const exp = value("#card-exp").trim();
  const cvc = digits(state.draft.cardCvc);
  const zip = digits(state.draft.cardZip);
  const consent = document.querySelector("#consent").checked;
  if (!luhn(number) || number.length < 13 || number.length > 19) {
    return fail("That card number doesn't check out.");
  }
  if (!expiryOk(exp)) return fail("Enter a future expiry as MM/YY.");
  if (cvc.length < 3 || cvc.length > 4) return fail("Enter the 3 or 4 digit security code.");
  if (zip.length < 5) return fail("Enter the billing ZIP.");
  if (!consent) return fail("The open-tab consent has to be checked.");
  state.consent = true;
  state.cardLast4 = number.slice(-4);
  state.draft = {};
  save();
  go("ready");
}

function savePayout() {
  const holder = value("#holder").trim();
  const bank = value("#bank").trim();
  const type = value("#acct-type");
  const routing = digits(value("#routing"));
  const account = digits(value("#acct"));
  const account2 = digits(value("#acct2"));
  state.draft = { holder, bank, routing, account, account2 };
  if (holder.length < 2) return fail("Enter the name on the bank account.");
  if (bank.length < 2) return fail("Enter the bank name.");
  if (!aba(routing)) return fail("That routing number doesn't check out.");
  if (account.length < 4 || account.length > 17) return fail("Enter the account number.");
  if (account !== account2) return fail("The account numbers don't match.");
  state.payout = {
    holder,
    bank,
    type,
    routingLast4: routing.slice(-4),
    accountLast4: account.slice(-4),
  };
  state.draft = {};
  save();
  go("ready");
}

function rememberCardDraft() {
  state.draft = {
    cardName: value("#card-name"),
    cardNumber: value("#card-number"),
    cardExp: value("#card-exp"),
    cardCvc: value("#card-cvc"),
    cardZip: value("#card-zip"),
  };
  state.consent = Boolean(document.querySelector("#consent")?.checked);
}

function expiryOk(text) {
  const match = text.match(/^(\d{2})\s*\/\s*(\d{2})$/);
  if (!match) return false;
  const month = Number(match[1]);
  const year = 2000 + Number(match[2]);
  if (month < 1 || month > 12) return false;
  const end = new Date(year, month, 1);
  return end > new Date();
}

function value(selector) {
  return document.querySelector(selector)?.value ?? "";
}

function fail(message) {
  state.error = message;
  render();
}

let cameraStream = null;
let scanTimer = 0;

async function startScan() {
  state.error = "";
  const video = document.querySelector("#preview");
  const status = document.querySelector("#scan-status");
  if (!navigator.mediaDevices?.getUserMedia) {
    status.textContent = "This browser can't open the camera. Type the code under the QR.";
    return;
  }
  try {
    cameraStream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "environment" },
      audio: false,
    });
  } catch (_) {
    status.textContent = "Camera permission was blocked. Type the code under the QR.";
    return;
  }
  video.hidden = false;
  video.srcObject = cameraStream;
  await video.play();
  if (!("BarcodeDetector" in window)) {
    status.textContent = "Point the camera if you like. This browser can't read the QR itself, so type the code under it.";
    return;
  }
  const detector = new BarcodeDetector({ formats: ["qr_code"] });
  status.textContent = "Looking for a QR code.";
  const tick = async () => {
    if (!cameraStream) return;
    try {
      const codes = await detector.detect(video);
      if (codes[0]?.rawValue) {
        document.querySelector("#toy").value = codes[0].rawValue.trim().toUpperCase();
        status.textContent = "Got it. Bind the toy if the code looks right.";
        stopCamera();
        video.hidden = true;
        return;
      }
    } catch (_) {}
    scanTimer = window.setTimeout(tick, 250);
  };
  tick();
}

function stopCamera() {
  window.clearTimeout(scanTimer);
  scanTimer = 0;
  if (cameraStream) {
    cameraStream.getTracks().forEach((track) => track.stop());
    cameraStream = null;
  }
}

render();
