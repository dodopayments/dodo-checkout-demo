import { createHmac, timingSafeEqual } from 'crypto'

const SECRET_PREFIX = 'whsec_'
const TOLERANCE_SECONDS = 5 * 60

export class WebhookVerificationError extends Error {}

type HeaderSource = { get(name: string): string | null }

/**
 * Verifies a Dodo Payments webhook (Standard Webhooks spec) and returns the
 * parsed payload. Throws WebhookVerificationError when the request isn't a
 * genuine, recent delivery signed with `secret`.
 *
 * The signature covers the exact bytes sent, so pass the raw body, not a
 * re-serialized object.
 */
export function verifyDodoWebhook<T = unknown>(
  rawBody: string,
  headers: HeaderSource,
  secret: string | undefined,
  now: number = Math.floor(Date.now() / 1000)
): T {
  const trimmed = (secret ?? '').trim()
  const key = trimmed.startsWith(SECRET_PREFIX) ? trimmed.slice(SECRET_PREFIX.length) : trimmed
  const keyBytes = Buffer.from(key, 'base64')
  if (keyBytes.length === 0) {
    // Without a key anyone could sign a payload, so refuse to run.
    throw new Error('DODO_PAYMENTS_WEBHOOK_KEY is not set')
  }

  const id = headers.get('webhook-id')
  const timestamp = headers.get('webhook-timestamp')
  const signatures = headers.get('webhook-signature')
  if (!id || !timestamp || !signatures) {
    throw new WebhookVerificationError('Missing webhook signature headers')
  }

  const sentAt = Number(timestamp)
  if (!Number.isInteger(sentAt) || Math.abs(now - sentAt) > TOLERANCE_SECONDS) {
    throw new WebhookVerificationError('Webhook timestamp is outside the allowed window')
  }

  const expected = createHmac('sha256', keyBytes)
    .update(`${id}.${timestamp}.${rawBody}`)
    .digest()

  // The header can hold several space-separated "v1,<base64>" signatures
  // (e.g. during key rotation); any one matching is enough.
  const matches = signatures.split(' ').some(entry => {
    const [version, signature] = entry.split(',')
    if (version !== 'v1' || !signature) return false
    const received = Buffer.from(signature, 'base64')
    return received.length === expected.length && timingSafeEqual(received, expected)
  })
  if (!matches) {
    throw new WebhookVerificationError('Invalid webhook signature')
  }

  return JSON.parse(rawBody) as T
}
