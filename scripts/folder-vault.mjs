#!/usr/bin/env node
/**
 * folder-vault — encrypt a whole folder into ONE plain-text file made of
 * ordinary English words, and decrypt it back.
 *
 *   node folder-vault.mjs encrypt [folder=.] [-o vault.txt] [-x name]...
 *   node folder-vault.mjs decrypt <vault.txt> [-o outFolder] [--force]
 *
 * Passphrase: typed at a hidden prompt, or taken from $VAULT_PASSPHRASE.
 *
 * Pipeline : folder -> archive -> brotli -> AES-256-GCM (key = scrypt(passphrase))
 *            -> bytes -> words (11 bits per word, 2048-word list embedded below).
 * Skipped  : anything pnpm/build can regenerate (node_modules, dist, ...), see
 *            DEFAULT_EXCLUDES, plus any previous "*-vault.txt" file.
 * Kept     : everything else, including dotfiles, .git and .env files
 *            (they are encrypted, so secrets are protected by the passphrase).
 *
 * KEEP A COPY OF THIS SCRIPT OUTSIDE THE FOLDER. The word list is part of the
 * format, so you need this exact file (or a copy of it) to decrypt later.
 * No dependencies — Node 18+ only.
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';

// ---------------------------------------------------------------- word list
// 2048 unique lowercase English words. Order is part of the file format: never edit.
const WORDS = `
able about above accept across action active actor adapt add added admit adult advice affair afraid
after again age agent agree ahead air alarm album alert alike alive all allow alone along alpha
always amber among ample anchor and angel anger angle angry animal ankle annual answer anyone apart
apple april apron arch area arena argue arm armor army around arrive arrow art artist ash aside ask
asleep aspect assist atlas atom attach attend attic august aunt author autumn avenue average avoid
awake award aware away awful axis baby back bacon bad badge bag bake balance bald ball bamboo banana
band bank bar barely bargain barn barrel base basic basket bat bath battle bay beach beam bean bear
beard beast beat beauty become bed bee beef before begin behind being believe bell belong below belt
bench bend beside best better beyond bicycle big bike bill bind bird birth bit bite bitter black
blade blame blank blanket blast blaze bleak blend bless blind blink block blood bloom blossom blouse
blue blunt board boat body boil bold bolt bomb bond bone bonus book boost boot border borrow boss
both bother bottle bottom bounce bound bowl box boy brain brake branch brass brave bread break
breath breeze brick bride bridge brief bright bring broad broken bronze brook broom brother brown
brush bubble bucket bud budget bug build bulb bull bundle burn burst bus bush busy butter button buy
buzz cabin cable cactus cage cake calm camel camera camp can canal candle candy cane canoe canvas
canyon cap cape capital captain car card care cargo carpet carry cart carve case cash castle casual
cat catch cattle cause cave cedar ceiling cell cellar cement center century cereal certain chain
chair chalk chance change channel chapter charge charm chart chase cheap check cheek cheer cheese
cherry chest chicken chief child chill chimney chin choice choose chorus chosen circle circus
citizen city civil claim clap clarify clash class clay clean clear clerk clever click client cliff
climb clinic clip clock close cloth cloud clover clown club clue clumsy cluster coach coal coast
coat cobweb coconut code coffee coil coin cold collar collect colony color column comb combine come
comfort comic common company compare compass complete concert conduct confirm connect consider
control cook cool cop copper copy coral cord core cork corn corner correct cost cottage cotton couch
cough could count country couple courage course court cousin cover cow coyote crab crack craft crane
crash crater crawl crayon crazy cream create credit creek crew cricket crime crisp critic crop cross
crowd crown cruel cruise crumb crush crust cry crystal cub cube cuddle culture cup cure curious
current curtain curve cushion custom cut cute cycle dad daily dairy daisy damage damp dance danger
dare dark dash date daughter dawn day dead deal dear debate debris decade decay decide decline deep
deer defeat defend define degree delay delight deliver demand den dense dentist deny depart depend
depth deputy desert design desk detail detect device devote dial diamond diary dice diet differ dig
digit dim dinner dinosaur dip direct dirt disease dish display distance dive divide dizzy doctor dog
doll dollar dolphin domain donate donkey door dose dot double dove down dozen draft dragon drama
draw dream dress drift drill drink drip drive drop drum dry dub duck due dull dumb during dust duty
dwarf eager eagle ear early earn earth ease east easy eat echo edge edit effort egg eight either
elbow elder elect elegant element elephant elite else embark emerge empty enable end enemy energy
engine enjoy enough ensure enter entire entry envelope equal equip era erase error escape essay
estate eternal even event ever every evidence evil exact example excess exchange excite excuse
exercise exist exit exotic expand expect expert explain expose express extend extra eye fabric face
fact fade fail faint fair faith fall false fame family famous fan fancy far farm fashion fast fat
father fault favor fear feast feather fee feed feel fellow fence fern ferry fetch fever few fiber
fiction field fifth fifty fig fight figure file fill film filter fin final find fine finger finish
fire firm first fish fit five fix flag flame flash flat flavor flee fleet flesh flight flip float
flock flood floor flour flow flower fluid flush fly foam focus fog foil fold folk follow food fool
foot force forest forget fork form fort forum forward fossil foster found four fox frame free freeze
fresh friend fringe frog front frost frozen fruit fuel full fun funny fur future gadget gain galaxy
gallery game gap garage garden garlic gas gate gather gauge gaze gear gem general genius gentle
genuine gesture get ghost giant gift giggle ginger giraffe girl give glad glance glass glide glimpse
globe gloom glory glove glow glue goal goat gold good goose gossip govern gown grab grace grade
grain grand grant grape graph grass gravity gray great green greet grid grief grill grin grip grit
grocery ground group grow grunt guard guess guest guide guilt guitar gulf gum gun guy gym habit hair
half hall hammer hand handle happy harbor hard harsh harvest hat hatch have hawk hay hazard head
health heart heat heavy hedge height hello helmet help hen herb herd here hero hidden high hill hint
hip hire history hit hobby hockey hold hole holiday hollow home honey hood hook hope horizon horn
horse hospital host hot hotel hour house hover hub hug huge human humble humor hundred hungry hunt
hurdle hurry hurt husband hybrid ice icon idea identify idle ignore ill image imitate immense impact
impose improve impulse inch include income index infant inform initial inject ink inn inner innocent
input inquiry insect inside inspire install intact interest into invest invite iron island issue
item ivory jacket jaguar jam jar jazz jelly jet jewel job join joke journey joy judge juice jump
jungle junior junk just kangaroo keen keep kernel kettle key kick kid kidney kind kingdom kiss kit
kitchen kite kitten kiwi knee knife knock know lab label labor ladder lady lake lamp language laptop
large later latin laugh laundry lava law lawn lawsuit layer lazy leader leaf learn leave lecture
left leg legal legend leisure lemon lend length lens leopard lesson letter level liar liberty
library license life lift light like limb limit link lion liquid list little live lizard load loan
lobster local lock logic lonely long loop lottery loud lounge love loyal lucky luggage lumber lunar
lunch luxury lyrics machine mad magic magnet maid mail main major make mammal man manage mandate
mango mansion manual maple marble march margin marine market marriage mask mass master match
material math matrix matter maximum maze meadow mean measure meat mechanic medal media melody melt
member memory mention menu mercy merge merit merry mesh message metal method middle midnight milk
million mimic mind minimum minor minute miracle mirror misery miss mistake mix mixed mixture mobile
model modify mom moment monitor monkey monster month moon moral more morning mosquito mother motion
motor mountain mouse move movie much muffin mule multiply muscle museum mushroom music must mutual
myself mystery myth naive name napkin narrow nasty nation nature near neck need negative neglect
neither nephew nerve nest net network neutral never news next nice night noble noise nominee noodle
normal north nose notable note nothing notice novel now nuclear number nurse nut oak obey object
oblige obscure observe obtain obvious occur ocean october odor off offer office often oil okay old
olive olympic omit once one onion online only open opera opinion oppose option orange orbit orchard
order ordinary organ orient original orphan ostrich other outdoor outer output outside oval oven
over own owner oxygen oyster ozone pact paddle page pair palace palm panda panel panic panther paper
parade parent park parrot party pass patch path patient patrol pattern pause pave payment peace
peanut pear peasant pelican pen penalty pencil people pepper perfect permit person pet phone photo
phrase physical piano picnic picture piece pig pigeon pill pilot pink pioneer pipe pistol pitch
pizza place planet plastic plate play please pledge pluck plug plunge poem poet point polar pole
police pond pony pool popular portion position possible post potato pottery poverty powder power
practice praise predict prefer prepare present pretty prevent price pride primary print priority
prison private prize problem process produce profit program project promote proof property prosper
protect proud provide public pudding pull pulp pulse pumpkin punch pupil puppy purchase purity
purpose purse push put puzzle pyramid quality quantum quarter question quick quit quiz quote rabbit
raccoon race rack radar radio rail rain raise rally ramp ranch random range rapid rare rate rather
raven raw razor ready real reason rebel rebuild recall receive recipe record recycle reduce reflect
reform refuse region regret regular reject relax release relief rely remain remember remind remove
render renew rent reopen repair repeat replace report require rescue resemble resist resource
response result retire retreat return reunion reveal review reward rhythm rib ribbon rice rich ride
ridge rifle right rigid ring riot ripple risk ritual rival river road roast robot robust rocket
romance roof rookie room rose rotate rough round route royal rubber rude rug rule run runway rural
sad saddle sadness safe sail salad salmon salon salt salute same sample sand satisfy sauce sausage
save say scale scan scare scatter scene scheme school science scissors scorpion scout scrap screen
script scrub sea search season seat second secret section security seed seek segment select sell
seminar senior sense sentence series service session settle setup seven shadow shaft shallow share
shed shell sheriff shield shift shine ship shiver shock shoe shoot shop short shoulder shove shrimp
shrug shuffle shy sibling sick side siege sight sign silent silk silly silver similar simple since
sing siren sister situate six size skate sketch ski skill skin skirt skull slab slam sleep slender
slice slide slight slim slogan slot slow slush small smart smile smoke smooth snack snake snap sniff
snow soap soccer social sock soda soft solar soldier solid solution solve someone song soon sorry
sort soul sound soup source south space spare spatial spawn speak special speed spell spend sphere
spice spider spike spin spirit split spoil sponsor spoon sport spot spray spread spring spy square
squeeze squirrel stable stadium staff stage stairs stamp stand start state stay steak steel stem
step stereo stick still sting stock stomach stone stool story stove strategy street strike strong
struggle student stuff stumble style subject submit subway success such sudden suffer sugar suggest
suit summer sun sunny sunset super supply supreme sure surface surge surprise surround survey
suspect sustain swallow swamp swap swarm swear sweet swift swim swing switch sword symbol symptom
syrup system table tackle tag tail talent talk tank tape target task taste tattoo taxi teach team
tell ten tenant tennis tent term test text thank that theme then theory there they thing this
thought three thrive throw thumb thunder ticket tide tiger tilt timber time tiny tip tired tissue
title toast tobacco today toddler toe together toilet token tomato tomorrow tone tongue tonight tool
tooth top topic topple torch tornado tortoise toss total tourist toward tower town toy track trade
traffic tragic train transfer trap trash travel tray treat tree trend trial tribe trick trigger trim
trip trophy trouble truck true truly trumpet trust truth try tube tuition tumble tuna tunnel turkey
turn turtle twelve twenty twice twin twist two type typical ugly umbrella unable unaware uncle
uncover under undo unfair unfold unhappy uniform unique unit universe unknown unlock until unusual
unveil update upgrade uphold upon upper upset urban urge usage use used useful useless usual utility
vacant vacuum vague valid valley valve van vanish vapor various vast vault vehicle velvet vendor
venture venue verb verify version very vessel veteran viable vibrant vicious victory video view
village vintage violin virtual virus visa visit visual vital vivid vocal voice void volcano volume
vote voyage wage wagon wait walk wall walnut want warfare warm warrior wash wasp waste water wave
way wealth weapon wear weasel weather web wedding weekend weird welcome west wet whale what wheat
wheel when where whip whisper wide width wife wild will win window wine wing wink winner winter wire
wisdom wise wish witness wolf woman wonder wood wool word work world worry worth wrap wreck wrestle
wrist write wrong yard year yellow you young youth zebra zero zone zoo
`.trim().split(/\s+/);

const INDEX = new Map(WORDS.map((w, i) => [w, i]));
if (WORDS.length !== 2048 || INDEX.size !== 2048) {
  throw new Error(`Corrupt word list (${WORDS.length} words, ${INDEX.size} unique); expected 2048.`);
}

// ------------------------------------------------------------------- config
const VERSION = 1;
const SCRYPT = { N: 1 << 17, r: 8, p: 1, maxmem: 256 * 1024 * 1024 };
const MIN_PASSPHRASE = 12;
const WORDS_PER_LINE = 12;
const DEFAULT_EXCLUDES = [
  'node_modules', '.pnpm-store', // pnpm install
  'dist', '.next', '.turbo', 'coverage', 'playwright-report', 'test-results', // build / test output
  '.DS_Store',
];
const VAULT_FILE_RE = /-vault\.txt$/;
// header = version(1) | salt(16) | iv(12) | ciphertextLength(4, big-endian)
const HEADER_LEN = 1 + 16 + 12 + 4;
const TAG_LEN = 16;

// ------------------------------------------------------- bytes <-> words
function bytesToWords(buf) {
  const out = [];
  let acc = 0, bits = 0;
  for (const b of buf) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 11) {
      bits -= 11;
      out.push(WORDS[(acc >> bits) & 2047]);
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out.push(WORDS[(acc << (11 - bits)) & 2047]);
  return out;
}

function wordsToBytes(words) {
  const out = Buffer.alloc(Math.floor((words.length * 11) / 8));
  let acc = 0, bits = 0, n = 0;
  for (let i = 0; i < words.length; i++) {
    const idx = INDEX.get(words[i]);
    if (idx === undefined) throw new Error(`Word #${i + 1} ("${words[i]}") is not in the word list — file damaged or edited.`);
    acc = (acc << 11) | idx;
    bits += 11;
    while (bits >= 8) {
      bits -= 8;
      out[n++] = (acc >> bits) & 255;
    }
    acc &= (1 << bits) - 1;
  }
  return out;
}

// ------------------------------------------------------------- crypto layer
const deriveKey = (pass, salt) => crypto.scryptSync(pass.normalize('NFKC'), salt, 32, SCRYPT);

function seal(plain, pass) {
  const salt = crypto.randomBytes(16);
  const iv = crypto.randomBytes(12);
  const header = Buffer.alloc(HEADER_LEN);
  header[0] = VERSION;
  salt.copy(header, 1);
  iv.copy(header, 17);
  header.writeUInt32BE(plain.length, 29); // AES-GCM is length-preserving
  const cipher = crypto.createCipheriv('aes-256-gcm', deriveKey(pass, salt), iv);
  cipher.setAAD(header);
  const ct = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([header, ct, cipher.getAuthTag()]);
}

function open(payload, pass) {
  if (payload.length < HEADER_LEN + TAG_LEN) throw new Error('Vault is too short — text truncated?');
  if (payload[0] !== VERSION) throw new Error(`Unsupported vault version ${payload[0]}.`);
  const header = payload.subarray(0, HEADER_LEN);
  const ctLen = header.readUInt32BE(29);
  if (payload.length < HEADER_LEN + ctLen + TAG_LEN) throw new Error('Vault is incomplete — some words are missing.');
  const ct = payload.subarray(HEADER_LEN, HEADER_LEN + ctLen);
  const tag = payload.subarray(HEADER_LEN + ctLen, HEADER_LEN + ctLen + TAG_LEN);
  const decipher = crypto.createDecipheriv('aes-256-gcm', deriveKey(pass, header.subarray(1, 17)), header.subarray(17, 29));
  decipher.setAAD(header);
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ct), decipher.final()]);
  } catch {
    throw new Error('Wrong passphrase, or the vault text was altered/corrupted.');
  }
}

// ------------------------------------------------------------ archive layer
// archive = u32 manifestLength | manifest JSON | file bytes in manifest order
function collect(root, excludes, skipPath) {
  const entries = [];
  const chunks = [];
  const skipped = new Map();
  const warn = [];
  const walk = (abs, rel) => {
    for (const name of fs.readdirSync(abs).sort()) {
      const a = path.join(abs, name);
      const r = rel ? `${rel}/${name}` : name;
      if (excludes.has(name) || VAULT_FILE_RE.test(name) || path.resolve(a) === skipPath) {
        skipped.set(name, (skipped.get(name) ?? 0) + 1);
        continue;
      }
      const st = fs.lstatSync(a);
      const mode = st.mode & 0o7777;
      if (st.isDirectory()) {
        entries.push({ p: r, t: 'd', m: mode, mt: st.mtimeMs });
        walk(a, r);
      } else if (st.isFile()) {
        const data = fs.readFileSync(a);
        entries.push({ p: r, t: 'f', m: mode, mt: st.mtimeMs, s: data.length });
        chunks.push(data);
      } else if (st.isSymbolicLink()) {
        entries.push({ p: r, t: 'l', l: fs.readlinkSync(a) });
      } else {
        warn.push(`${r} (unsupported file type, skipped)`);
      }
    }
  };
  walk(root, '');
  const manifest = Buffer.from(JSON.stringify({ v: VERSION, root: path.basename(root), entries }));
  const len = Buffer.alloc(4);
  len.writeUInt32BE(manifest.length);
  return { archive: Buffer.concat([len, manifest, ...chunks]), entries, skipped, warn };
}

function safeTarget(outRoot, rel) {
  const segs = typeof rel === 'string' ? rel.split('/') : [];
  if (!segs.length || segs.some((s) => s === '' || s === '.' || s === '..' || s.includes('\0') || s.includes('\\'))) {
    throw new Error(`Unsafe path in vault: ${JSON.stringify(rel)}`);
  }
  const target = path.join(outRoot, ...segs);
  if (!target.startsWith(outRoot + path.sep)) throw new Error(`Path escapes output folder: ${JSON.stringify(rel)}`);
  return target;
}

function extract(archive, outRoot) {
  const mlen = archive.readUInt32BE(0);
  const manifest = JSON.parse(archive.subarray(4, 4 + mlen).toString('utf8'));
  if (manifest.v !== VERSION) throw new Error('Unsupported archive version.');
  let pos = 4 + mlen;
  fs.mkdirSync(outRoot, { recursive: true });
  const dirs = [], links = [];
  let files = 0;
  for (const e of manifest.entries) {
    const target = safeTarget(outRoot, e.p);
    if (e.t === 'd') {
      fs.mkdirSync(target, { recursive: true });
      dirs.push([target, e]);
    } else if (e.t === 'f') {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, archive.subarray(pos, pos + e.s));
      pos += e.s;
      fs.chmodSync(target, e.m);
      fs.utimesSync(target, e.mt / 1000, e.mt / 1000);
      files++;
    } else if (e.t === 'l') {
      links.push([target, e]); // created last so no later write can pass through a link
    }
  }
  for (const [target, e] of links) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.symlinkSync(e.l, target);
  }
  for (const [target, e] of dirs.reverse()) { // children first
    fs.chmodSync(target, e.m);
    fs.utimesSync(target, e.mt / 1000, e.mt / 1000);
  }
  return { files, dirs: dirs.length, links: links.length, root: manifest.root };
}

// ------------------------------------------------------------- passphrase
function readHidden(prompt) {
  if (!process.stdin.isTTY) {
    throw new Error('No terminal for a hidden prompt. Set the VAULT_PASSPHRASE environment variable instead.');
  }
  return new Promise((resolve) => {
    let s = '';
    process.stderr.write(prompt);
    process.stdin.setRawMode(true);
    process.stdin.setEncoding('utf8');
    process.stdin.resume();
    const finish = () => {
      process.stdin.setRawMode(false);
      process.stdin.pause();
      process.stdin.off('data', onData);
      process.stderr.write('\n');
    };
    const onData = (chunk) => {
      for (const c of chunk) {
        if (c === '\r' || c === '\n' || c === '\u0004') { finish(); return resolve(s); }
        if (c === '\u0003') { finish(); process.exit(130); }
        if (c === '\u007f' || c === '\b') s = s.slice(0, -1);
        else if (c >= ' ') s += c;
      }
    };
    process.stdin.on('data', onData);
  });
}

async function getPassphrase(confirm) {
  let pass = process.env.VAULT_PASSPHRASE;
  if (pass === undefined || pass === '') {
    pass = await readHidden('Passphrase: ');
    if (confirm && pass !== (await readHidden('Repeat passphrase: '))) throw new Error('Passphrases do not match.');
  }
  if (confirm && pass.length < MIN_PASSPHRASE) {
    throw new Error(`Passphrase too short (${pass.length}). Use at least ${MIN_PASSPHRASE} characters — the vault can be attacked offline.`);
  }
  if (!pass) throw new Error('Empty passphrase.');
  return pass;
}

// ---------------------------------------------------------------- commands
const human = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`);

async function encryptCmd(a) {
  const root = path.resolve(a.positional[0] ?? '.');
  if (!fs.statSync(root, { throwIfNoEntry: false })?.isDirectory()) throw new Error(`Not a folder: ${root}`);
  const out = path.resolve(a.output ?? `${path.basename(root)}-vault.txt`);
  const pass = await getPassphrase(true);
  const excludes = new Set([...DEFAULT_EXCLUDES, ...a.exclude]);

  const { archive, entries, skipped, warn } = collect(root, excludes, out);
  const packed = zlib.brotliCompressSync(archive, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: 11,
      [zlib.constants.BROTLI_PARAM_LGWIN]: 24,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: archive.length,
    },
  });
  const payload = seal(packed, pass);
  const words = bytesToWords(payload);
  if (!wordsToBytes(words).subarray(0, payload.length).equals(payload)) throw new Error('Internal word-encoding check failed.');

  const lines = [];
  for (let i = 0; i < words.length; i += WORDS_PER_LINE) lines.push(words.slice(i, i + WORDS_PER_LINE).join(' '));
  fs.writeFileSync(out, lines.join('\n') + '\n', { mode: 0o600 });

  const nf = entries.filter((e) => e.t === 'f').length;
  console.log(`Encrypted ${nf} files, ${entries.length - nf} folders/links (${human(archive.length)} -> ${human(packed.length)} compressed)`);
  console.log(`Wrote ${out}  (${words.length.toLocaleString()} words, ${human(fs.statSync(out).size)})`);
  if (skipped.size) console.log('Skipped (regenerable):', [...skipped].map(([k, v]) => `${k} x${v}`).join(', '));
  for (const w of warn) console.warn('Warning:', w);
}

async function decryptCmd(a) {
  const src = a.positional[0];
  if (!src) throw new Error('Usage: decrypt <vault.txt> [-o outFolder]');
  const text = fs.readFileSync(path.resolve(src), 'utf8');
  const words = text.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (!words.length) throw new Error('No words found in file.');
  const payload = wordsToBytes(words);

  const out = path.resolve(a.output ?? `${path.basename(src).replace(VAULT_FILE_RE, '').replace(/\.txt$/, '')}-restored`);
  if (fs.existsSync(out) && fs.readdirSync(out).length && !a.force) {
    throw new Error(`Output folder is not empty: ${out}  (choose another with -o, or pass --force)`);
  }
  const pass = await getPassphrase(false);
  const archive = zlib.brotliDecompressSync(open(payload, pass));
  const r = extract(archive, out);
  console.log(`Restored ${r.files} files, ${r.dirs} folders, ${r.links} links into ${out}`);
  console.log('Re-create the skipped parts with:  pnpm install');
}

// --------------------------------------------------------------------- main
function parseArgs(argv) {
  const a = { positional: [], exclude: [], force: false, output: undefined };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '-o' || x === '--output') a.output = argv[++i];
    else if (x === '-x' || x === '--exclude') a.exclude.push(argv[++i]);
    else if (x === '--force') a.force = true;
    else if (x.startsWith('-')) throw new Error(`Unknown option ${x}`);
    else a.positional.push(x);
  }
  return a;
}

const USAGE = `folder-vault — folder <-> single English-words text file

  node folder-vault.mjs encrypt [folder=.] [-o vault.txt] [-x extraExcludeName]...
  node folder-vault.mjs decrypt <vault.txt> [-o outFolder] [--force]

Passphrase: hidden prompt, or VAULT_PASSPHRASE env var (min ${MIN_PASSPHRASE} chars when encrypting).
Always skipped: ${DEFAULT_EXCLUDES.join(', ')}, *-vault.txt`;

try {
  const [cmd, ...rest] = process.argv.slice(2);
  if (cmd === 'encrypt' || cmd === 'enc') await encryptCmd(parseArgs(rest));
  else if (cmd === 'decrypt' || cmd === 'dec') await decryptCmd(parseArgs(rest));
  else { console.log(USAGE); process.exitCode = cmd ? 1 : 0; }
} catch (err) {
  console.error(`Error: ${err.message}`);
  process.exitCode = 1;
}
