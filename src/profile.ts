import type { ActiveGame, FinishedGame, PlayerRecord, ProfileResponse } from '../server/store';
import type { MatchResult } from './online-match';
import { signInLink, type Session } from './account';

/** Where this browser keeps the seat token for a game. */
export const seatKey = (game: string) => `night-gambit:${game}`;

const reasons: Record<MatchResult['reason'], string> = {
  checkmate: 'Checkmate', stalemate: 'Stalemate', concession: 'Concession', resignation: 'Resignation', agreement: 'Agreement',
  'dead-position': 'Dead position', 'no-mating-potential': 'Concession without mating material',
  threefold: 'Threefold repetition', fivefold: 'Fivefold repetition', 'fifty-move': '50-move rule', 'seventy-five-move': '75-move rule',
};

/** A finished game's outcome for the player, with the score written player-first (1–0 is a win). */
export function gameScore({ side, result }: Pick<FinishedGame, 'side' | 'result'>): { outcome: 'Win' | 'Loss' | 'Draw'; score: string; reason: string } {
  const reason = reasons[result.reason];
  if (result.winner === null) return { outcome: 'Draw', score: '½–½', reason };
  return result.winner === side ? { outcome: 'Win', score: '1–0', reason } : { outcome: 'Loss', score: '0–1', reason };
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function recordSummary({ played, wins, draws, losses }: PlayerRecord): string {
  if (!played) return 'No finished games yet.';
  return `${count(played, 'finished game', 'finished games')}: ${count(wins, 'win', 'wins')}, ${count(draws, 'draw', 'draws')}, ${count(losses, 'loss', 'losses')}.`;
}

function query<T extends Element>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

function hasSeat(game: string): boolean {
  try {
    return localStorage.getItem(seatKey(game)) !== null;
  } catch {
    return false;
  }
}

function span(className: string, text: string): HTMLSpanElement {
  const element = document.createElement('span');
  element.className = className;
  element.textContent = text;
  return element;
}

/** The /profile page: the signed-in player's rating, active games and game history, plus states for signed-out and unnamed accounts. */
export function initProfile({ onExpired }: { onExpired: () => void }): { update: (session: Session) => void } {
  const root = query<HTMLElement>('#profile');
  const title = query<HTMLElement>('#profile-title');
  const rating = query<HTMLElement>('#profile-rating');
  const ratingValue = query<HTMLSpanElement>('#profile-rating > span');
  const summary = query<HTMLElement>('#profile-summary');
  const signIn = query<HTMLElement>('#profile-sign-in');
  const activePanel = query<HTMLElement>('#profile-active');
  const activeRows = query<HTMLTableSectionElement>('#profile-active-rows');
  const activeStatus = query<HTMLElement>('#profile-active-status');
  const historyPanel = query<HTMLElement>('#profile-history');
  const accountPanel = query<HTMLElement>('#profile-account');
  const table = query<HTMLTableElement>('#profile-games');
  const rows = query<HTMLTableSectionElement>('#profile-game-rows');
  const status = query<HTMLElement>('#profile-games-status');
  const retry = query<HTMLButtonElement>('#profile-games-retry');
  const more = query<HTMLButtonElement>('#profile-games-more');
  const create = query<HTMLAnchorElement>('#profile-games-create');
  const dateFormat = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' });

  let shown: string | null = null;
  let next: string | null = null;
  let failedPage: string | null = null;
  let loading = false;
  let expired = false;
  let generation = 0;

  root.hidden = false;
  document.title = 'Your profile — Perks & Pawns';
  summary.textContent = 'Loading your profile…';

  /** The row header: opponent, then when the game started and which side the player has. */
  function gameHeader(game: ActiveGame | FinishedGame, unnamed: string, ongoing: boolean): { cell: HTMLTableCellElement; date: string } {
    const cell = document.createElement('th');
    cell.scope = 'row';
    const time = document.createElement('time');
    time.dateTime = game.startedAt;
    time.textContent = dateFormat.format(new Date(game.startedAt));
    const chip = span(`side-chip side-chip-${game.side}`, '');
    chip.setAttribute('aria-hidden', 'true');
    const side = span('profile-side', `${ongoing ? 'You play' : 'You played'} ${game.side === 'white' ? 'White' : 'Black'}`);
    side.prepend(chip);
    const meta = span('profile-game-meta', '');
    meta.append(...(ongoing ? ['Started ', time] : [time]), ' · ', side);
    cell.append(span(game.opponent ? 'profile-opponent' : 'profile-opponent profile-unnamed', game.opponent ?? unnamed), meta);
    return { cell, date: time.textContent };
  }

  function renderActive(game: ActiveGame): HTMLTableRowElement {
    const row = document.createElement('tr');
    const waiting = game.status === 'waiting';
    const { cell, date } = gameHeader(game, waiting ? 'Not joined yet' : 'Anonymous player', true);
    row.append(cell);
    const state = row.insertCell();
    state.className = 'profile-result';
    state.append(span(waiting ? 'profile-outcome status-waiting' : 'profile-outcome', waiting ? 'Waiting for opponent' : 'In progress'));
    if (hasSeat(game.id)) {
      const link = document.createElement('a');
      link.className = 'profile-continue';
      link.href = `/?game=${encodeURIComponent(game.id)}`;
      link.textContent = 'Continue';
      link.setAttribute('aria-label', game.opponent ? `Continue game against ${game.opponent}` : `Continue game started ${date}`);
      state.append(link);
    }
    return row;
  }

  function renderFinished(game: FinishedGame): HTMLTableRowElement {
    const row = document.createElement('tr');
    row.append(gameHeader(game, 'Anonymous player', false).cell);
    const { outcome, score, reason } = gameScore(game);
    const scoreCell = row.insertCell();
    scoreCell.className = 'profile-score';
    scoreCell.textContent = score;
    const result = row.insertCell();
    result.className = 'profile-result';
    result.append(span(`profile-outcome outcome-${outcome.toLowerCase()}`, outcome), span('profile-reason', reason));
    return row;
  }

  function showActive(games: ActiveGame[], more: boolean) {
    activeRows.replaceChildren(...games.map(renderActive));
    activePanel.hidden = games.length === 0;
    activeStatus.textContent = [
      more ? `Showing your ${games.length} most recently played active games.` : '',
      games.some(game => !hasSeat(game.id)) ? 'Games without Continue can only be resumed in the browser where you created or joined them.' : '',
    ].filter(Boolean).join(' ');
  }

  function showing(total: number): string {
    if (next) return `Showing your ${total} most recent games.`;
    return total === 1 ? 'Showing your only game.' : `Showing all ${total} games.`;
  }

  async function load(before: string | null) {
    const id = ++generation;
    loading = true;
    retry.hidden = true;
    if (before) {
      more.setAttribute('aria-disabled', 'true');
      more.textContent = 'Loading older games…';
    } else status.textContent = 'Loading your games…';
    let response: Response | null = null;
    try {
      response = await fetch(`/api/profile${before ? `?before=${encodeURIComponent(before)}` : ''}`, { cache: 'no-store' });
    } catch {
      response = null;
    }
    const body = response?.ok ? await response.json().catch(() => null) as ProfileResponse | null : null;
    if (id !== generation) return;
    loading = false;
    more.removeAttribute('aria-disabled');
    more.textContent = 'Show older games';
    if (response?.status === 401) {
      expired = true;
      onExpired();
      return;
    }
    const hadFocus = document.activeElement === more || document.activeElement === retry;
    if (!body || !Array.isArray(body.games) || !Number.isInteger(body.rating)) {
      failedPage = before;
      status.textContent = before
        ? 'Couldn’t load older games. Check your connection and try again.'
        : 'Couldn’t load your profile. Check your connection and try again.';
      more.hidden = true;
      retry.hidden = false;
      if (hadFocus) retry.focus();
      return;
    }
    ratingValue.textContent = String(body.rating);
    rating.hidden = false;
    if (body.record) summary.textContent = recordSummary(body.record);
    if (body.active) showActive(body.active, body.moreActive === true);
    rows.append(...body.games.map(renderFinished));
    next = body.next;
    const total = rows.childElementCount;
    const ongoing = activeRows.childElementCount > 0;
    table.hidden = total === 0;
    create.hidden = total > 0 || ongoing;
    more.hidden = !next;
    status.textContent = total ? showing(total)
      : ongoing ? 'Your games appear here once they finish.'
      : 'No games yet. Games you create or join while signed in appear here.';
    if (hadFocus && more.hidden) status.focus();
  }

  more.addEventListener('click', () => {
    if (!loading && next) void load(next);
  });
  retry.addEventListener('click', () => {
    if (!loading) void load(failedPage);
  });

  function update(session: Session) {
    const { user, providers } = session;
    const name = user?.username ?? null;
    if (name !== null && name === shown) return;
    const wasShown = shown !== null;
    generation++;
    loading = false;
    shown = name;
    next = failedPage = null;
    rows.replaceChildren();
    activeRows.replaceChildren();
    activeStatus.textContent = '';
    activePanel.hidden = table.hidden = retry.hidden = more.hidden = create.hidden = true;
    status.textContent = '';
    rating.hidden = true;
    ratingValue.textContent = '';
    historyPanel.hidden = accountPanel.hidden = name === null;
    signIn.hidden = user !== null;
    title.textContent = name ?? 'Your profile';
    document.title = `${name ?? 'Your profile'} — Perks & Pawns`;
    if (!user) {
      summary.textContent = !providers.length ? 'Sign-in isn’t available on this server.'
        : expired ? 'Your sign-in expired. Sign in again to see your profile.'
        : 'Sign in to see the games you’ve played and manage your account.';
      signIn.replaceChildren(...providers.map(provider => signInLink(provider, () => '?to=profile', 'power-confirm room-link')));
      const focused = document.activeElement;
      if (wasShown && (!focused || focused === document.body || [accountPanel, historyPanel, activePanel].some(panel => panel.contains(focused)))) title.focus();
    } else if (name === null) {
      summary.textContent = 'Choose a username to finish setting up your profile.';
    } else {
      expired = false;
      summary.textContent = '';
      void load(null);
    }
  }

  return { update };
}
