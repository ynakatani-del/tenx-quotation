export async function waitForQuotationSignature(image, timeoutMs = 8000) {
  if (!image?.src) return false

  const source = image.src
  let timer
  try {
    await Promise.race([
      image.decode(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Signature loading timed out')), timeoutMs)
      }),
    ])
    return image.isConnected && image.src === source && image.complete && image.naturalWidth > 0
  } catch {
    return false
  } finally {
    clearTimeout(timer)
  }
}

export function quotationSignatureRetryUrl(source, version) {
  if (!source) return ''
  try {
    const url = new URL(source)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return source
    url.searchParams.set('print_retry', version)
    return url.href
  } catch {
    return source
  }
}
