import assert from 'node:assert/strict'
import test from 'node:test'
import { quotationSignatureRetryUrl, waitForQuotationSignature } from '../src/lib/quotationPrintSignature.js'

test('printing waits for the signature to decode', async () => {
  let resolveDecode
  const image = {
    src: 'https://example.test/signature.png', isConnected: true,
    complete: false, naturalWidth: 0,
    decode: () => new Promise(resolve => { resolveDecode = resolve }),
  }
  let done = false
  const waiting = waitForQuotationSignature(image).then(result => { done = true; return result })
  await Promise.resolve()
  assert.equal(done, false)
  image.complete = true
  image.naturalWidth = 100
  resolveDecode()
  assert.equal(await waiting, true)
})

test('failed, missing, detached, replaced or stalled signatures are not printable', async () => {
  const image = {
    src: 'https://example.test/signature.png', isConnected: true,
    complete: true, naturalWidth: 100, decode: () => Promise.resolve(),
  }
  assert.equal(await waitForQuotationSignature(null), false)
  assert.equal(await waitForQuotationSignature({ ...image, naturalWidth: 0 }), false)
  assert.equal(await waitForQuotationSignature({ ...image, isConnected: false }), false)
  assert.equal(await waitForQuotationSignature({ ...image, decode: () => Promise.reject(new Error()) }), false)
  assert.equal(await waitForQuotationSignature({ ...image, decode: () => new Promise(() => {}) }, 5), false)
  const replaced = { ...image, async decode() { this.src = 'https://example.test/different.png' } }
  assert.equal(await waitForQuotationSignature(replaced), false)
})

test('retry reloads HTTP images without dropping an existing version', () => {
  assert.equal(quotationSignatureRetryUrl('https://example.test/signature.png?v=1', 2),
    'https://example.test/signature.png?v=1&print_retry=2')
  assert.equal(quotationSignatureRetryUrl('data:image/png;base64,AAAA', 2), 'data:image/png;base64,AAAA')
})
