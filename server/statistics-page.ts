import { isPowerId, powerDetails } from '../src/powerups';
import { escapeHtml } from './html';
import { statisticsPeriods, type PowerStatistics, type StatisticsPeriod } from './power-statistics';

const orderLabels = {
  activations: 'Activations',
  bans: 'Ban rate',
  picks: 'Pick rate',
  wins: 'Win rate',
} as const;

type Order = keyof typeof orderLabels;
const isOrder = (value: string | null): value is Order => value !== null && Object.hasOwn(orderLabels, value);
const formatCount = new Intl.NumberFormat('en');
const formatRate = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 1 });
const count = (n: number) => formatCount.format(n);
const name = (id: string) => isPowerId(id) ? powerDetails(id).name : id;
const ratio = (n: number, total: number) => total ? n / total : -1;
const rate = (n: number, total: number) => total ? formatRate.format(n / total) : '&mdash;';
const fraction = (n: number, total: number) => total ? `${count(n)} / ${count(total)}` : '0 recorded';

export function statisticsPage(data: PowerStatistics, period: StatisticsPeriod, orderParam: string | null): string {
  const order = isOrder(orderParam) ? orderParam : 'activations';
  const href = (p: StatisticsPeriod, o = order) => `/statistics?period=${p.id}&amp;order=${o}`;
  const periods = statisticsPeriods.map(p => `<a href="${href(p)}"${p === period ? ' aria-current="page"' : ''}>${p.label}</a>`).join('');
  const score = {
    activations: (card: PowerStatistics['cards'][number]) => card.activations,
    bans: (card: PowerStatistics['cards'][number]) => ratio(card.banned, card.drafted),
    picks: (card: PowerStatistics['cards'][number]) => ratio(card.picked, card.choices),
    wins: (card: PowerStatistics['cards'][number]) => ratio(card.wins, card.wins + card.losses),
  }[order];
  const heading = (key: Order) => `<th scope="col"${order === key ? ' aria-sort="descending"' : ''}><a href="${href(period, key)}">${orderLabels[key]}</a></th>`;
  const rows = [...data.cards].sort((a, b) => score(b) - score(a) || b.activations - a.activations || name(a.id).localeCompare(name(b.id))).map(card => `
    <tr><th scope="row">${escapeHtml(name(card.id))}</th>
      <td>${rate(card.banned, card.drafted)}<small>${fraction(card.banned, card.drafted)}</small></td>
      <td>${rate(card.picked, card.choices)}<small>${fraction(card.picked, card.choices)}</small></td>
      <td>${count(card.activations)}</td>
      <td>${count(card.wins)} / ${count(card.losses)} / ${count(card.draws)}</td>
      <td>${rate(card.wins, card.wins + card.losses)}</td>
    </tr>`).join('');
  const pairs = [...data.pairs].sort((a, b) => (b.firstPicks + b.secondPicks) - (a.firstPicks + a.secondPicks)
    || name(a.first).localeCompare(name(b.first)) || name(a.second).localeCompare(name(b.second))).map(pair => {
    const total = pair.firstPicks + pair.secondPicks;
    const picks = (n: number) => `${count(n)} <small>${rate(n, total)}</small>`;
    return `<tr><th scope="row">${escapeHtml(name(pair.first))} <span class="versus">vs</span> ${escapeHtml(name(pair.second))}</th>
      <td>${picks(pair.firstPicks)}</td><td>${picks(pair.secondPicks)}</td><td>${count(total)}</td></tr>`;
  }).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Power-up statistics · Perks &amp; Pawns</title>
<style>
*{box-sizing:border-box}
body{margin:0;background:#211d25;color:#f5eadc;font:16px/1.5 system-ui,sans-serif;color-scheme:dark}
header{background:#2a242d;border-bottom:1px solid #52434b;padding:14px clamp(16px,5vw,72px)}
header a{color:inherit;text-decoration:none;font-weight:700;letter-spacing:.08em}header span{color:#eab48e}
main{max-width:1160px;margin:auto;padding:clamp(28px,5vw,56px) clamp(16px,4vw,40px) 64px}
h1,h2,p{margin:0}h1{font-size:clamp(30px,5vw,46px);letter-spacing:-.035em;line-height:1.12}
h2{font-size:clamp(21px,3vw,26px);letter-spacing:-.02em}
p{color:#d3c0b9;max-width:70ch;margin-top:8px}
a{color:#f3c39f;text-underline-offset:.2em}a:hover{text-decoration-thickness:2px}
a:focus-visible,[tabindex]:focus-visible{outline:3px solid #f1bd8f;outline-offset:3px}
.skip{position:absolute;top:8px;left:16px;background:#211d25;padding:8px;transform:translateY(-200%)}.skip:focus{transform:none}
nav{display:flex;gap:8px;flex-wrap:wrap;margin:20px 0 12px}
nav a{display:inline-flex;align-items:center;min-height:44px;padding:6px 12px;border:1px solid #a87d7b;text-decoration:none}
nav a:hover{background:#493640}nav a[aria-current]{background:#eab48e;color:#211d25;border-color:#eab48e;font-weight:700}
.sample{font-variant-numeric:tabular-nums}.sample strong{color:#f5eadc}
section{margin-top:32px}section p{font-size:.9375rem}
.table-wrap{overflow:auto;margin-top:12px;border-top:1px solid #765e62}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums;font-size:.9375rem}
th,td{border-bottom:1px solid #52434b;padding:10px 12px;text-align:right;vertical-align:top}
thead th{background:#2a242d;white-space:nowrap;font-weight:600}
thead a{display:inline-flex;align-items:center;min-height:24px}
thead th[aria-sort] a::after{content:"";margin-left:5px;border:4px solid transparent;border-top-color:currentColor;transform:translateY(2px)}
th:first-child{text-align:left;padding-left:10px;min-width:9rem}
tbody th{font-weight:600}td{white-space:nowrap}small{display:block;color:#d3c0b9;font-size:.8125rem}
.versus{color:#d3c0b9;font-weight:400}.empty{padding:12px 0;border-top:1px solid #765e62}
.scroll-hint{display:none}
@media(max-width:600px){
  .scroll-hint{display:block;font-size:.8125rem}
  .cards :is(th,td){padding-inline:8px}
  .cards th:first-child{position:sticky;left:0;min-width:8rem}
  .cards tbody th{background:#211d25}
  .table-wrap:focus-visible{outline-offset:0}
}
</style></head><body><a class="skip" href="#main">Skip to statistics</a>
<header><a href="/">PERKS <span>&amp;</span> PAWNS</a></header>
<main id="main"><h1>Power-up statistics</h1>
<p>Compare what players ban, pick, and win with in completed online games, including guest games.</p>
<nav aria-label="Game completion period">${periods}</nav>
<p class="sample"><strong>${count(data.games)}</strong> completed games &middot; <strong>${count(data.offers)}</strong> recorded offers &middot; <strong>${count(data.choices)}</strong> resolved two-card choices</p>
${data.games === 0 ? '<p class="empty">No online games finished in this period. Choose another period to see more history.</p>' : `
<section aria-labelledby="cards-title"><h2 id="cards-title">By power-up</h2>
${pairs ? '<p><a href="#pairs-title">Jump to card matchups</a></p>' : ''}
${rows ? `<p class="scroll-hint">Scroll the table for activations and outcomes.</p>
<div class="table-wrap" role="region" aria-labelledby="cards-title" tabindex="0"><table class="cards" aria-labelledby="cards-title" aria-describedby="rates"><thead><tr>
<th scope="col">Power-up</th>${heading('bans')}${heading('picks')}${heading('activations')}<th scope="col">W / L / D</th>${heading('wins')}
</tr></thead><tbody>${rows}</tbody></table></div>
<p id="rates">Ban rate is bans per game in which the card appeared in the pre-game draft. Pick rate counts only resolved two-card choices. Win rate excludes draws; W / L / D count each seat once per game and card, even when that seat used it more than once.</p>
<p>Win rates show association, not the effect of a card. Read them alongside the sample sizes.</p>` : '<p class="empty">No power-up activity was recorded for these games.</p>'}</section>
<section aria-labelledby="pairs-title"><h2 id="pairs-title">Which card won the choice?</h2>
<p>Picks when two cards were offered together, ordered by the number of resolved choices. Unanswered offers and choices without a reliable pair are excluded.</p>
${pairs ? `<div class="table-wrap" role="region" aria-labelledby="pairs-title" tabindex="0"><table aria-labelledby="pairs-title"><thead><tr>
<th scope="col">Pair</th><th scope="col">First card picks</th><th scope="col">Second card picks</th><th scope="col">Choices</th>
</tr></thead><tbody>${pairs}</tbody></table></div>` : '<p class="empty">No resolved two-card choices in this period.</p>'}</section>`}
</main></body></html>`;
}
