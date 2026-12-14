// Usage:  PW='your long passphrase' node vault-scripts.mjs enc
//         PW='your long passphrase' node vault-scripts.mjs dec
// enc: scripts/ -> scripts-vault.txt     dec: scripts-vault.txt -> scripts-restored/
import fs from 'fs'
import c from 'crypto'
import z from 'zlib'

const key = salt => c.scryptSync(process.env.PW, salt, 32, { N: 2 ** 17, maxmem: 2 ** 28 })

if (process.argv[2] == 'enc') {
  const files = {}
  for (const f of fs.readdirSync('scripts', { recursive: true })) {
    if (fs.statSync('scripts/' + f).isFile()) files[f] = fs.readFileSync('scripts/' + f, 'base64')
  }
  const salt = c.randomBytes(16)
  const iv = c.randomBytes(12)
  const k = c.createCipheriv('aes-256-gcm', key(salt), iv)
  const body = Buffer.concat([k.update(z.gzipSync(JSON.stringify(files))), k.final()])
  fs.writeFileSync('scripts-vault.txt', Buffer.concat([salt, iv, k.getAuthTag(), body]).toString('base64'))
  console.log(Object.keys(files).length + ' files encrypted')
} else {
  const b = Buffer.from(fs.readFileSync('scripts-vault.txt', 'utf8'), 'base64')
  const k = c.createDecipheriv('aes-256-gcm', key(b.subarray(0, 16)), b.subarray(16, 28))
  k.setAuthTag(b.subarray(28, 44))
  const body = Buffer.concat([k.update(b.subarray(44)), k.final()])
  const files = JSON.parse(z.gunzipSync(body))
  for (const f in files) {
    if (f.includes('..')) throw new Error('bad path ' + f)
    const out = 'scripts-restored/' + f
    fs.mkdirSync(out.slice(0, out.lastIndexOf('/')), { recursive: true })
    fs.writeFileSync(out, files[f], 'base64')
  }
  console.log(Object.keys(files).length + ' files restored')
}
