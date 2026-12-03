// Reads a customer's request with Claude and proposes the jobs it asks for.
// The AI only proposes; a person reviews every job before it is created.
import { cleanForm, TRAVELER_FIELDS } from './catalog.js';

// US dollars per million tokens (input, output), for the cost shown to staff.
const PRICES = { 'claude-sonnet-5-5': [2, 10], 'claude-haiku-5-5': [0.1, 0.5], 'claude-opus-5-5': [4, 20] };

const FIELD_GUIDE = TRAVELER_FIELDS.map((f) => `${f.key} (${f.type === 'check' ? 'true if requested' : f.type === 'element' ? 'name of an extra element to analyse' : 'text'}): ${[f.section, f.row, f.label].filter(Boolean).join(' / ')}`).join('\n');

const SYSTEM = `You read incoming test requests for W.H. Laboratories, a materials testing lab in Houston (chemical analysis, NDE, mechanical testing, metallography, welder and procedure qualification, welding).
Customers send purchase orders, their own forms, emails, shipping papers and handwritten notes. Work out which lab jobs are being requested and record them with the record_request tool. Always call that tool exactly once.

Rules:
- Record only what the documents say. Leave a field empty when it is not stated; never guess a PO number, due date, specification or contact detail.
- One job per coupon or sample that needs its own traveler. Welder qualifications are one job per welder and position. Several identical parts on one order line that get the same tests (for example 4 nozzles for MP and LP) are ONE job: start materialDescription with the quantity in brackets, for example "(4) Nozzle Stub End ...", and leave "coupons" at 1. Use "coupons" above 1 only when the documents ask for a separate report for each piece.
- W.H. Laboratories, WH Labs and Whitehouse Lab are the lab itself, never the customer. The customer is the company sending the work.
- A handwritten number in the form YY-MMDD-NN (for example 26-1006-13, or a range such as 26-1006-10/15) is the lab's own lab number, written on the paper by lab staff. Never record it as the customer's tag, job or PO number. When such numbers are written beside individual lines (for example -12/13 beside one welder's 3G/4G line), they show how the lab split the request into jobs: one job per number, in that order.
- tagNumber is the customer's own tag, job or work order number; leave it empty when none is given.
- Welder qualification descriptions follow this pattern: thickness and material, "Welded plate" or "Welded pipe", position, welder name, for example: 1" A36 Welded plate, 4G, Ramon Ramirez. The acceptance code (AWS D14.1, ASME IX) goes in the test's spec box, not in the description. A line listing two positions (3G / 4G) is two coupons and two jobs, one per position.
- Do not use remarks to explain your reading of the form; put doubts in "check".
- materialDescription follows the lab's style: size and material, form, then identifiers, for example: 1/2" 4140 Welded plate, WPS: BFS-4140-ISO, 2G, ENiCrFe-3, Justin Jones. Include heat numbers, WPS, position, process, filler, welder name and stamp when given.
- poNumber: use "Verbal" only if the documents say the order is verbal.
- dueOn: a date as YYYY-MM-DD only when a due or need-by date is stated. Mark rush when the request says rush, expedite, ASAP or overtime.
- form holds the tests, using the traveler's own boxes. For bends, the value is how many of that bend. For spec fields give the code or specification as written (for example ASME IX, AWS D1.1, ASTM E18).
- Tensile tests on a welded coupon for a welder or procedure qualification are reduced-section tensiles: tick RST, one tensile row per tensile requested (two rows at most).
- When a number of tests is given but a detail the boxes need is not (for example "4 bends" with no root/face/side), do not drop the number: start remarks with it (for example "4 bends requested, type not stated") and add a check item.
- The summary is written for lab staff in plain statements; never write in the first person.
- Put special instructions that have no box (return samples, what to show on the report, who gets the report) in remarks.
- jobType is "welding" only when the lab itself is asked to weld something; testing of welds is "process".
- In "check" list only real doubts that could change the job: handwriting you could not read with confidence, a conflict between documents, a test you could not map to a box, a detail the description needs that is missing (such as thickness). Three items at most, most important first. Do not list things you read clearly, do not explain routine choices, and never mention the lab's own handwritten lab number in the summary, remarks or check.
- Visual or other NDE on a coupon with no heat treatment mentioned goes in the Before PWHT row; that is routine and needs no check item.
- In "questions" list what must be asked of the customer before work can start, if anything.

The traveler's test boxes (use these exact keys in "form"):
${FIELD_GUIDE}`;

const text = { type: 'string' };
const flag = { type: 'boolean' };
const TOOL = {
  name: 'record_request',
  description: 'Record the lab jobs this request asks for, for a person at the lab to review.',
  input_schema: {
    type: 'object',
    properties: {
      summary: { type: 'string', description: 'One or two plain sentences on what was sent and what is being asked.' },
      jobs: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            jobType: { type: 'string', enum: ['process', 'welding'] },
            customer: text, customerRep: text, customerEmail: text, customerPhone: text, poNumber: text, tagNumber: { type: 'string', description: "The customer's tag, job or work order number." },
            dueOn: { type: 'string', description: 'YYYY-MM-DD, or empty.' },
            materialDescription: text, remarks: text,
            rush: flag, witness: flag, failureAnalysis: flag, nuclear: flag, litigation: flag, asme: flag, asmeSerial: text,
            form: { type: 'object', description: 'Traveler test boxes: key -> true for tick boxes, or text.', additionalProperties: true },
            operations: { type: 'array', description: 'Welding jobs only: the steps in order.', items: { type: 'object', properties: { description: text, documentRef: text }, required: ['description'] } },
            coupons: { type: 'integer', description: 'How many identical coupons this job description covers. Usually 1.' },
            check: { type: 'array', items: text, description: 'Things a person should verify on this job.' },
          },
          required: ['jobType', 'customer', 'materialDescription'],
        },
      },
      questions: { type: 'array', items: text },
    },
    required: ['summary', 'jobs'],
  },
};

const clip = (v, n) => String(v ?? '').trim().slice(0, n);
const lines = (v, n = 10) => (Array.isArray(v) ? v.map((x) => clip(x, 300)).filter(Boolean).slice(0, n) : []);

// Keeps only the traveler boxes that exist, in the shape the app stores.
function pickForm(input) {
  if (!input || typeof input !== 'object') return {};
  const known = new Map(TRAVELER_FIELDS.map((f) => [f.key, f]));
  const kept = {};
  for (const [key, value] of Object.entries(input)) {
    const f = known.get(key);
    if (!f) continue;
    kept[key] = f.type === 'check' ? value === true || /^(true|yes|x)$/i.test(String(value)) : value;
  }
  return cleanForm(kept) || {};
}

export function tidyProposal(input) {
  const jobs = (Array.isArray(input?.jobs) ? input.jobs : []).slice(0, 30).map((j) => {
    const welding = j?.jobType === 'welding';
    return {
      jobType: welding ? 'welding' : 'process',
      customer: clip(j.customer, 120), customerRep: clip(j.customerRep, 120), customerEmail: clip(j.customerEmail, 200), customerPhone: clip(j.customerPhone, 40),
      poNumber: clip(j.poNumber, 80), tagNumber: clip(j.tagNumber, 120), dueOn: /^\d{4}-\d{2}-\d{2}$/.test(String(j.dueOn)) && !Number.isNaN(Date.parse(j.dueOn)) ? j.dueOn : '',
      materialDescription: clip(j.materialDescription, 1000), remarks: clip(j.remarks, 2000),
      rush: j.rush === true, witness: j.witness === true, failureAnalysis: j.failureAnalysis === true, nuclear: j.nuclear === true, litigation: j.litigation === true,
      asme: j.asme === true, asmeSerial: clip(j.asmeSerial, 80),
      form: welding ? {} : pickForm(j.form),
      operations: welding ? (Array.isArray(j.operations) ? j.operations : []).map((o) => ({ description: clip(o?.description, 500), documentRef: clip(o?.documentRef, 300) })).filter((o) => o.description).slice(0, 13) : [],
      coupons: Number.isInteger(j.coupons) && j.coupons > 1 ? Math.min(j.coupons, 20) : 1,
      check: lines(j.check),
    };
  });
  return { summary: clip(input?.summary, 600), jobs, questions: lines(input?.questions) };
}

// Matches a name read from a request to one of the lab's existing customers, so the
// same company is not added twice. Exact match first (ignoring case and punctuation);
// otherwise the single customer whose name starts with it, or that it starts with
// ("Konecranes" -> "Konecranes NDT Company"). Anything ambiguous is left as read.
const plainName = (v) => String(v).toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').replace(/\b(inc|llc|ltd|co|corp|corporation|company|lp)\b/g, ' ').replace(/\s+/g, ' ').trim();
export function matchCustomer(name, customers) {
  const want = plainName(name);
  if (!want) return name;
  const plain = customers.map((c) => [c, plainName(c)]).filter(([, p]) => p);
  const exact = plain.filter(([, p]) => p === want);
  if (exact.length) return exact[0][0];
  const near = plain.filter(([, p]) => p.startsWith(`${want} `) || want.startsWith(`${p} `));
  return near.length === 1 ? near[0][0] : name;
}

// documents: [{ name, mode: 'text'|'pdf'|'image', text?, data?: Buffer, mediaType? }]
export function buildRequest({ model, documents, note, today }) {
  const content = [];
  for (const d of documents) {
    if (d.mode === 'pdf') content.push({ type: 'text', text: `Document: ${d.name} (scanned)` }, { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: d.data.toString('base64') } });
    else if (d.mode === 'image') content.push({ type: 'text', text: `Document: ${d.name} (photo or scan)` }, { type: 'image', source: { type: 'base64', media_type: d.mediaType, data: d.data.toString('base64') } });
    else content.push({ type: 'text', text: `Document: ${d.name}\n\n${d.text}` });
  }
  if (note) content.push({ type: 'text', text: `Typed in by lab staff (an email or their own notes):\n\n${note}` });
  content.push({ type: 'text', text: `Today is ${today}. Record this request with the record_request tool.` });
  return { model, max_tokens: 6000, system: SYSTEM, tools: [TOOL], tool_choice: { type: 'auto' }, messages: [{ role: 'user', content }] };
}

export function costOf(model, usage) {
  const [inRate, outRate] = PRICES[model] || [];
  const input = (usage?.input_tokens || 0) + (usage?.cache_creation_input_tokens || 0) + (usage?.cache_read_input_tokens || 0);
  const output = usage?.output_tokens || 0;
  return { model, inputTokens: input, outputTokens: output, dollars: inRate === undefined ? null : Math.round(((input * inRate + output * outRate) / 1e6) * 10000) / 10000 };
}

// Sends the request to the Claude API. Tests replace this through config.claude.call.
async function callClaude(config, body) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-api-key': config.claude.apiKey, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(180000),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error(data?.error?.message || `The Claude API answered ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

export async function readRequest(config, { documents, note, customers }) {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago' }).format(new Date());
  const body = buildRequest({ model: config.claude.model, documents, note, today });
  const data = await (config.claude.call || callClaude)(config, body);
  const call = (data.content || []).find((b) => b.type === 'tool_use' && b.name === TOOL.name);
  if (!call) throw new Error('The AI answered without recording any labs. Try again, or enter the lab by hand.');
  const proposal = tidyProposal(call.input);
  for (const job of proposal.jobs) job.customer = matchCustomer(job.customer, customers || []);
  return { proposal, usage: costOf(data.model || config.claude.model, data.usage) };
}
