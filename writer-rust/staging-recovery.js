const retryable = new Set([
  'auth', 'blocked', 'url', 'settings', 'hostkey', 'fingerprint', 'tls', 'key',
  'ppk', 'public', 'passphrase', 'secret', 'account', 'busy',
])

export function stagingAction(error) {
  if (!error) return 'stage'
  if (error === 'uncertain' || error === 'verification_pending') return 'verify'
  return retryable.has(error) ? 'retry' : 'reload'
}

export function recoveryAddress(value) {
  try {
    const parsed = new URL(value.trim())
    if (parsed.protocol === 'https:' && !parsed.username && !parsed.password && !parsed.hash) {
      return parsed.href
    }
  } catch {
    // Incomplete input while the user is typing.
  }
  return null
}

export function localImagePreview(source) {
  return /^attachments\/[a-f0-9]{64}\.(?:png|jpg|gif|webp|avif)$/.test(source) ||
    /^data:image\/(?:png|jpeg|gif|webp|avif);base64,[a-z0-9+/]+=*$/i.test(source) ? source : ''
}

export function referenceCounts(sources) {
  const counts = new Map()
  for (const source of sources) if (source) counts.set(source, (counts.get(source) ?? 0) + 1)
  return counts
}

export function createVerifiedAssociations() {
  const proofs = new Map()
  return {
    record(draftId, {source, url, status}) {
      if (!draftId || !localImagePreview(source) || !recoveryAddress(url ?? '')) return
      // Only retain persistent local references, not clipboard data URLs.
      if (!source.startsWith('attachments/')) return
      const pairs = proofs.get(draftId) ?? new Map()
      if (status === 'verified' || status === 'recovered') {
        const urls = pairs.get(source) ?? new Set()
        urls.add(url)
        pairs.set(source, urls)
        proofs.set(draftId, pairs)
      } else if (status === 'unverified' || status === 'verification_pending') {
        pairs.get(source)?.delete(url)
      }
    },
    forDraft(draftId) {
      return [...(proofs.get(draftId) ?? [])].flatMap(([local, urls])=>[...urls].map(remote=>({local,remote})))
    },
  }
}

export const verifiedAssociations = createVerifiedAssociations()
