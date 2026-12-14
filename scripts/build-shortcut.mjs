#!/usr/bin/env node
/**
 * Builds and signs the "Capture Finance Message" Apple Shortcut.
 *
 * The shortcut contains NO real values. Endpoint, token, device ID and bank
 * phrases are asked for when the user adds it (Shortcuts "import questions").
 * Message triggers are added by the user afterwards (docs/deployment-guide.md, Part 6).
 *
 * Requires macOS with the `shortcuts` CLI and an Apple ID (for `--mode anyone`).
 * Usage: node scripts/build-shortcut.mjs [--no-sign]
 * Output: app/public/shortcuts/capture-finance-message.shortcut
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('..', import.meta.url));
const outDir = join(root, 'app/public/shortcuts');
const unsignedXml = join(root, '.shortcut-build.unsigned.plist');
const unsigned = join(root, '.shortcut-build.unsigned.shortcut');
const signed = join(outDir, 'capture-finance-message.shortcut');

// Patterns: keep in sync with docs/deployment-guide.md, Part 6 (Steps 4 and 5).
const P = {
  otp: String.raw`(\b[0-9]{4,8}\s+is\s+(your|the)\b)|(\b(OTP|one[ -]?time password|verification code|passcode|password|code)\s*(is|:|-)?\s*[0-9]{4,8}\b)`,
  amount: String.raw`(rs\.?|inr|₹)\s?[0-9,]+(\.[0-9]{1,2})?`,
  verb: String.raw`\b(debited|credited|spent|paid|sent|withdrawn|refund(ed)?|received|reversed)\b`,
  account: String.raw`\b(a/c|acct|account|card|upi|vpa|ref)\b`,
  card: String.raw`\b(?:\d[ -]?){9,15}(\d{4})\b`,
  balance: String.raw`(?:avl\.?|available|closing|total)?\s*bal(?:ance)?\.?\s*(?::|is)?\s*(?:rs\.?|inr|₹)?\s*[0-9,]+(?:\.[0-9]{1,2})?`,
};

// ---------------------------------------------------------------------------
// Shortcut value helpers (WF serialization formats)
// ---------------------------------------------------------------------------
const named = (name) => ({ Type: 'Variable', VariableName: name });
const output = (uuid, name) => ({ Type: 'ActionOutput', OutputUUID: uuid, OutputName: name });
const shortcutInput = () => ({ Type: 'ExtensionInput' });
const attach = (ref) => ({ Value: ref, WFSerializationType: 'WFTextTokenAttachment' });
/** Text with embedded variables: parts are strings or variable refs. */
function tokens(...parts) {
  let string = '';
  const attachmentsByRange = {};
  for (const p of parts) {
    if (typeof p === 'string') string += p;
    else {
      attachmentsByRange[`{${string.length}, 1}`] = p; // NSRange: UTF-16 units
      string += '\uFFFC'; // object replacement character marks a variable
    }
  }
  return { Value: { string, attachmentsByRange }, WFSerializationType: 'WFTextTokenString' };
}
const text = (s) => tokens(s);
const dictField = (items) => ({
  Value: {
    WFDictionaryFieldValueItems: items.map(([key, value, type = 0]) => ({
      WFItemType: type, // 0 text, 3 number
      WFKey: text(key),
      WFValue: typeof value === 'string' ? text(value) : tokens(value),
    })),
  },
  WFSerializationType: 'WFDictionaryFieldValue',
});

const actions = [];
const add = (id, params = {}) => {
  const UUID = params.UUID ?? randomUUID().toUpperCase();
  actions.push({ WFWorkflowActionIdentifier: `is.workflow.actions.${id}`, WFWorkflowActionParameters: { UUID, ...params } });
  return UUID;
};
const comment = (s) => add('comment', { WFCommentActionText: s });
const setVar = (name, ref) => add('setvariable', { WFVariableName: name, WFInput: attach(ref) });

// Conditions: 4 is · 100 has any value · 101 does not have any value
function ifBlock(input, condition, thenFn, elseFn, extra = {}) {
  const group = randomUUID().toUpperCase();
  add('conditional', { GroupingIdentifier: group, WFControlFlowMode: 0, WFCondition: condition, WFInput: { Type: 'Variable', Variable: attach(input) }, ...extra });
  thenFn?.();
  add('conditional', { GroupingIdentifier: group, WFControlFlowMode: 1 });
  elseFn?.();
  add('conditional', { GroupingIdentifier: group, WFControlFlowMode: 2 });
}
function stopUnless(patternTokens, condition) {
  const m = add('text.match', { WFMatchTextPattern: patternTokens, text: tokens(named('Msg')), WFMatchTextCaseSensitive: false });
  ifBlock(output(m, 'Matches'), condition, () => add('exit'));
}

// ---------------------------------------------------------------------------
// 1. Settings (answered via import questions when the shortcut is added)
// ---------------------------------------------------------------------------
const importQuestions = [];
function setting(name, placeholder, question) {
  importQuestions.push({ ActionIndex: actions.length, Category: 'Parameter', ParameterKey: 'WFTextActionText', Text: question, DefaultValue: placeholder });
  const t = add('gettext', { WFTextActionText: text(placeholder) });
  setVar(name, output(t, 'Text'));
}
comment('SETTINGS — answered when you add this shortcut. To change later, edit the four Text actions below.');
setting('Endpoint', 'https://YOUR-PROJECT.supabase.co/functions/v1/ingest-message', 'Paste the Endpoint from the app (More → SMS capture → New token).');
setting('Token', 'ftk_PASTE_YOUR_TOKEN', 'Paste the X-Ingest-Token from the app. Never share this shortcut after adding it.');
setting('DeviceID', 'iphone', 'Device ID — exactly as entered when creating the token.');
setting('Phrases', 'debited from ICICI Bank|spent on HDFC Bank', 'Your bank phrases, separated by | (copy them word-for-word from real alerts).');

// ---------------------------------------------------------------------------
// 2. Message text (or ask for one when run by hand, for testing)
// ---------------------------------------------------------------------------
comment('MESSAGE — from the Message trigger, or a pasted test SMS when you tap the shortcut yourself.');
ifBlock(shortcutInput(), 101, () => {
  const ask = add('ask', { WFAskActionPrompt: 'Paste a test bank SMS', WFInputType: 'Text' });
  setVar('Msg', output(ask, 'Provided Input'));
}, () => {
  setVar('Msg', shortcutInput());
});

// ---------------------------------------------------------------------------
// 3. On-phone checks: nothing is sent unless all pass
// ---------------------------------------------------------------------------
comment('CHECKS — stop unless: one of your phrases, not an OTP, has an amount, a money word and an account word.');
stopUnless(tokens(named('Phrases')), 101);
stopUnless(text(P.otp), 100);
stopUnless(text(P.amount), 101);
stopUnless(text(P.verb), 101);
stopUnless(text(P.account), 101);

// ---------------------------------------------------------------------------
// 4. Redact card numbers and balances
// ---------------------------------------------------------------------------
comment('CLEAN — full card numbers become XX1234; balances are removed.');
for (const [find, repl] of [[P.card, 'XX$1'], [P.balance, ' Bal [redacted]']]) {
  const r = add('text.replace', {
    WFInput: tokens(named('Msg')), WFReplaceTextFind: find, WFReplaceTextReplace: repl,
    WFReplaceTextRegularExpression: true, WFReplaceTextCaseSensitive: false,
  });
  setVar('Msg', output(r, 'Updated Text'));
}

// ---------------------------------------------------------------------------
// 5. Timestamp + unique ID (MD5 hex; the backend accepts it as a UUID)
// ---------------------------------------------------------------------------
comment('ID — capture time (ISO 8601) and a unique ID for this message.');
const now = add('date', { WFDateActionMode: 'Current Date' });
const fmt = add('format.date', { WFDate: tokens(output(now, 'Date')), WFDateFormatStyle: 'ISO 8601', WFISO8601IncludeTime: true });
setVar('CapturedAt', output(fmt, 'Formatted Date'));
const rnd = add('number.random', { WFRandomNumberMinimum: 0, WFRandomNumberMaximum: 999999999 });
const seed = add('gettext', { WFTextActionText: tokens(named('CapturedAt'), ' ', output(rnd, 'Random Number'), ' ', named('Msg')) });
const hash = add('hash', { WFHashType: 'MD5', WFInput: tokens(output(seed, 'Text')) });
setVar('EventID', output(hash, 'Hash'));

// ---------------------------------------------------------------------------
// 6. Send
// ---------------------------------------------------------------------------
comment('SEND — POST to your backend with the device token.');
const send = add('downloadurl', {
  WFURL: tokens(named('Endpoint')),
  WFHTTPMethod: 'POST',
  ShowHeaders: true,
  WFHTTPHeaders: dictField([
    ['Content-Type', 'application/json'],
    ['X-Ingest-Token', named('Token')],
    ['Idempotency-Key', named('EventID')],
  ]),
  WFHTTPBodyType: 'JSON',
  WFJSONValues: dictField([
    ['schema_version', '1', 3],
    ['client_event_id', named('EventID')],
    ['device_id', named('DeviceID')],
    ['source', 'apple_shortcuts_message'],
    ['sender_rule_label', 'iOS message trigger'],
    ['message', named('Msg')],
    ['captured_at', named('CapturedAt')],
    ['shortcut_version', '2.0'],
  ]),
});

// ---------------------------------------------------------------------------
// 7. Verify the receipt
// ---------------------------------------------------------------------------
comment('CHECK — the backend echoes the ID back; warn if it did not.');
const got = add('getvalueforkey', { WFDictionaryKey: 'client_event_id', WFGetDictionaryValueType: 'Value', WFInput: attach(output(send, 'Contents of URL')) });
ifBlock(output(got, 'Dictionary Value'), 4, null, () => {
  add('notification', { WFNotificationActionBody: 'Finance capture failed — check the SMS capture screen in the app.', WFNotificationActionSound: true });
}, { WFConditionalActionString: tokens(named('EventID')) });

// ---------------------------------------------------------------------------
// Workflow wrapper
// ---------------------------------------------------------------------------
const workflow = {
  WFWorkflowClientVersion: '2700',
  WFWorkflowMinimumClientVersion: 900,
  WFWorkflowMinimumClientVersionString: '900',
  WFWorkflowName: 'Capture Finance Message',
  WFWorkflowIcon: { WFWorkflowIconStartColor: 431817727, WFWorkflowIconGlyphNumber: 59511 },
  WFWorkflowTypes: [],
  WFWorkflowInputContentItemClasses: ['WFStringContentItem', 'WFGenericFileContentItem'],
  WFWorkflowOutputContentItemClasses: [],
  WFWorkflowHasShortcutInputVariables: true,
  WFWorkflowImportQuestions: importQuestions,
  WFWorkflowActions: actions,
};

// Minimal XML plist serializer.
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
function plist(v, ind = '') {
  const i = ind + '\t';
  if (typeof v === 'string') return `${ind}<string>${esc(v)}</string>`;
  if (typeof v === 'boolean') return `${ind}<${v}/>`;
  if (typeof v === 'number') return Number.isInteger(v) ? `${ind}<integer>${v}</integer>` : `${ind}<real>${v}</real>`;
  if (Array.isArray(v)) return v.length ? `${ind}<array>\n${v.map((x) => plist(x, i)).join('\n')}\n${ind}</array>` : `${ind}<array/>`;
  const keys = Object.keys(v);
  if (!keys.length) return `${ind}<dict/>`;
  return `${ind}<dict>\n${keys.map((k) => `${i}<key>${esc(k)}</key>\n${plist(v[k], i)}`).join('\n')}\n${ind}</dict>`;
}
const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0">\n${plist(workflow)}\n</plist>\n`;

writeFileSync(unsignedXml, xml);
execFileSync('plutil', ['-lint', unsignedXml], { stdio: 'inherit' });
// `shortcuts sign` wants a binary plist with a .shortcut extension.
execFileSync('plutil', ['-convert', 'binary1', '-o', unsigned, unsignedXml]);
console.log(`actions: ${actions.length}, import questions: ${importQuestions.length}`);

if (process.argv.includes('--no-sign')) {
  console.log(`unsigned plist: ${unsigned}`);
} else {
  mkdirSync(outDir, { recursive: true });
  execFileSync('shortcuts', ['sign', '--mode', 'anyone', '--input', unsigned, '--output', signed], { stdio: 'inherit' });
  console.log(`signed: ${signed}`);
}
