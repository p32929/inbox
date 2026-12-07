// Cloudflare Email Worker: sends every mail to our own inbox server. No packages.
// Settings: INBOX_URL (variable, e.g. https://inbox.yourdomain.com) and INGEST_SECRET (secret).
// Note: text holds the RAW mail (headers + body), html is empty. Workers cannot parse MIME without a package.
export default {
  async email(message, env) {
    const raw = await new Response(message.raw).text();
    const body = JSON.stringify({
      from: message.from,
      to: message.to,
      subject: message.headers.get('subject') || '',
      date: message.headers.get('date') || '',
      text: raw,
      html: '',
      raw_size: message.rawSize,
    });
    let res;
    try {
      res = await fetch(env.INBOX_URL + '/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-ingest-secret': env.INGEST_SECRET },
        body,
      });
    } catch (e) {
      message.setReject('Inbox is not reachable right now. Please try again later.');
      return;
    }
    if (!res.ok) message.setReject('Inbox refused the message (' + res.status + '). Please try again later.');
  },
};
