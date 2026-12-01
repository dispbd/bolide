import { httpTransport, type HttpTransportOptions } from './transports.ts'
import type { MailTransport, OutgoingMail } from './mailer.ts'

// Presets for common mail APIs, on top of httpTransport. String attachment content is text (as with SMTP);
// providers take base64.
const base64 = (content: string | Uint8Array) => Buffer.from(content).toString('base64')
/** `"Ann <ann@x.io>"` → name and email. */
const parse = (address: string) => {
  const m = /^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/.exec(address)
  return m ? { name: m[1] || undefined, email: m[2]! } : { name: undefined, email: address.trim() }
}
const optional = <T>(list: readonly T[]) => (list.length ? list : undefined)
type Common = Pick<HttpTransportOptions, 'timeout'>

/** Resend (resend.com). */
export function resendTransport(options: Common & { apiKey: string }): MailTransport {
  return httpTransport({
    ...options,
    url: 'https://api.resend.com/emails',
    headers: { authorization: `Bearer ${options.apiKey}` },
    body: (m: OutgoingMail) => ({
      from: m.from,
      to: m.to,
      cc: optional(m.cc),
      bcc: optional(m.bcc),
      reply_to: m.replyTo,
      subject: m.subject,
      text: m.text,
      html: m.html,
      headers: m.headers,
      attachments: m.attachments?.map((a) => ({ filename: a.filename, content: base64(a.content), content_type: a.contentType })),
    }),
    id: (json) => (json as { id?: string } | undefined)?.id,
  })
}

/** Postmark (postmarkapp.com), with a server token. */
export function postmarkTransport(options: Common & { serverToken: string; messageStream?: string }): MailTransport {
  return httpTransport({
    ...options,
    url: 'https://api.postmarkapp.com/email',
    headers: { 'x-postmark-server-token': options.serverToken, accept: 'application/json' },
    body: (m: OutgoingMail) => ({
      From: m.from,
      To: m.to.join(', '),
      Cc: optional(m.cc)?.join(', '),
      Bcc: optional(m.bcc)?.join(', '),
      ReplyTo: m.replyTo,
      Subject: m.subject,
      TextBody: m.text,
      HtmlBody: m.html,
      Headers: m.headers && Object.entries(m.headers).map(([Name, Value]) => ({ Name, Value })),
      Attachments: m.attachments?.map((a) => ({ Name: a.filename, Content: base64(a.content), ContentType: a.contentType ?? 'application/octet-stream' })),
      MessageStream: options.messageStream,
    }),
    id: (json) => (json as { MessageID?: string } | undefined)?.MessageID,
  })
}

/** SendGrid (sendgrid.com). It answers 202 with the id in a header. */
export function sendgridTransport(options: Common & { apiKey: string }): MailTransport {
  const people = (list: readonly string[]) => optional(list.map(parse))
  return httpTransport({
    ...options,
    url: 'https://api.sendgrid.com/v3/mail/send',
    headers: { authorization: `Bearer ${options.apiKey}` },
    body: (m: OutgoingMail) => ({
      personalizations: [{ to: people(m.to), cc: people(m.cc), bcc: people(m.bcc) }],
      from: parse(m.from),
      reply_to: m.replyTo ? parse(m.replyTo) : undefined,
      subject: m.subject,
      content: [...(m.text !== undefined ? [{ type: 'text/plain', value: m.text }] : []), ...(m.html !== undefined ? [{ type: 'text/html', value: m.html }] : [])],
      headers: m.headers,
      attachments: m.attachments?.map((a) => ({ filename: a.filename, content: base64(a.content), type: a.contentType })),
    }),
    id: (_json, res) => res.headers.get('x-message-id') ?? undefined,
  })
}

/** Mailpit (mailpit.axllent.org), the local mail catcher: `url` is its web address, `http://localhost:8025`. */
export function mailpitTransport(options: Common & { url: string }): MailTransport {
  const person = (a: string) => {
    const p = parse(a)
    return { Email: p.email, ...(p.name ? { Name: p.name } : {}) }
  }
  return httpTransport({
    ...options,
    url: `${options.url.replace(/\/$/, '')}/api/v1/send`,
    body: (m: OutgoingMail) => ({
      From: person(m.from),
      To: m.to.map(person),
      Cc: optional(m.cc.map(person)),
      Bcc: optional([...m.bcc]),
      ReplyTo: m.replyTo ? [person(m.replyTo)] : undefined,
      Subject: m.subject,
      Text: m.text,
      HTML: m.html,
      Headers: m.headers,
      Attachments: m.attachments?.map((a) => ({ Filename: a.filename, Content: base64(a.content), ContentType: a.contentType })),
    }),
    id: (json) => (json as { ID?: string } | undefined)?.ID,
  })
}
