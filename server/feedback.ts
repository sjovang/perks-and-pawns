type Feedback = { id: string; message: string; created_at: Date };

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, character => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

export function feedbackPage(feedback: Feedback[]): string {
  const entries = feedback.map(entry => {
    const time = entry.created_at.toISOString();
    return `<li><div class="entry"><time datetime="${time}">${time.replace('T', ' ').replace(/\.\d{3}Z$/, ' UTC')}</time>
      <p>${escapeHtml(entry.message)}</p>
      <form method="post" action="/feedback/${escapeHtml(entry.id)}/discard"><button type="submit" aria-label="Discard feedback from ${time}">Discard</button></form></div></li>`;
  }).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Feedback · Perks &amp; Pawns</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#211d25;color:#f5eadc;font:16px/1.5 system-ui,sans-serif}
header{background:#2a242d;border-bottom:1px solid #52434b;padding:14px clamp(20px,5vw,72px)}
header a{color:#f5eadc;text-decoration:none;font-weight:700;letter-spacing:.08em}header span{color:#eab48e}
main{max-width:800px;margin:auto;padding:clamp(32px,6vw,64px) 20px}
h1{font-size:clamp(32px,5vw,48px);letter-spacing:-.04em;line-height:1.1;margin:0}
.intro{color:#d3c0b9;margin:12px 0 32px}.count{color:#eab48e;font-weight:700}
ol{padding:0;margin:0;list-style:none;border-top:1px solid #765e62}
.entry{padding:20px 0;border-bottom:1px solid #765e62}
time{color:#d3c0b9;font-size:13px;font-variant-numeric:tabular-nums}
.entry p{margin:8px 0 16px;white-space:pre-wrap;overflow-wrap:anywhere;line-height:1.6}
button{font:600 14px system-ui,sans-serif;cursor:pointer;color:#f5eadc;background:#302830;border:1px solid #a87d7b;min-height:44px;padding:8px 15px}
button:hover{background:#493640}a:focus-visible,button:focus-visible{outline:3px solid #f1bd8f;outline-offset:3px}
.empty{padding:24px 0;color:#d3c0b9;border-top:1px solid #765e62}
</style></head><body><header><a href="/">PERKS <span>&amp;</span> PAWNS</a></header>
<main><h1>Player feedback</h1><p class="intro"><span class="count">${feedback.length}</span> ${feedback.length === 1 ? 'message' : 'messages'} · Oldest first</p>
${entries ? `<ol>${entries}</ol>` : '<p class="empty">No feedback yet.</p>'}
</main></body></html>`;
}
