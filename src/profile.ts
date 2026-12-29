import type { ActiveGame, FinishedGame, PlayerRecord, ProfileResponse } from '../server/store';
import type { MatchResult } from './online-match';
import { call as accountRequest, signInLink, type Session } from './account';
import { isPieceType, pieceTypes, type PieceType } from './game';
import { sprite } from './piece-art';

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
  const portrait = query<HTMLElement>('#profile-avatar');
  const changeAvatar = query<HTMLButtonElement>('#change-avatar');
  const avatarForm = query<HTMLFormElement>('#avatar-form');
  const avatarFields = query<HTMLFieldSetElement>('#avatar-form fieldset');
  const avatarOptions = query<HTMLElement>('#avatar-options');
  const avatarStatus = query<HTMLElement>('#avatar-status');
  const rating = query<HTMLElement>('#profile-rating');
  const ratingValue = query<HTMLSpanElement>('#profile-rating > span');
  const summary = query<HTMLElement>('#profile-summary');
  const signIn = query<HTMLElement>('#profile-sign-in');
  const activePanel = query<HTMLElement>('#profile-active');
  const activeRows = query<HTMLTableSectionElement>('#profile-active-rows');
  const activeStatus = query<HTMLElement>('#profile-active-status');
  const discardStatus = query<HTMLElement>('#profile-discard-status');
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
  let activeGeneration = 0;

  root.hidden = false;
  document.title = 'Your profile — Perks & Pawns';
  summary.textContent = 'Loading your profile…';

  const choices = pieceTypes.map(type => {
    const label = document.createElement('label');
    const input = document.createElement('input');
    input.type = 'radio';
    input.name = 'avatar';
    input.value = type;
    const art = span('avatar-tile', '');
    art.innerHTML = sprite({ side: 'white', type });
    art.append(type[0].toUpperCase() + type.slice(1));
    label.append(input, art);
    avatarOptions.append(label);
    return input;
  });

  function showAvatar(type: PieceType) {
    portrait.innerHTML = sprite({ side: 'white', type });
    portrait.setAttribute('aria-label', `Avatar: ${type}`);
    portrait.hidden = changeAvatar.hidden = false;
    for (const choice of choices) choice.defaultChecked = choice.value === type;
  }

  function editAvatar(open: boolean) {
    avatarForm.reset();
    avatarForm.hidden = !open;
    changeAvatar.setAttribute('aria-expanded', String(open));
    avatarStatus.textContent = '';
    if (open) choices.find(choice => choice.checked)?.focus();
    else changeAvatar.focus();
  }

  changeAvatar.addEventListener('click', () => editAvatar(avatarForm.hidden));
  query('#cancel-avatar').addEventListener('click', () => editAvatar(false));
  avatarForm.addEventListener('submit', async event => {
    event.preventDefault();
    if (avatarFields.disabled) return;
    const avatar = new FormData(avatarForm).get('avatar');
    if (!isPieceType(avatar)) {
      avatarStatus.textContent = 'Choose a piece to save your avatar.';
      return;
    }
    const name = shown;
    avatarFields.disabled = changeAvatar.disabled = true;
    avatarStatus.textContent = 'Saving avatar…';
    const { status } = await accountRequest('/api/auth/avatar', 'POST', { avatar });
    avatarFields.disabled = changeAvatar.disabled = false;
    if (name !== shown) return;
    if (status === 401) {
      avatarStatus.textContent = 'Your sign-in expired. Sign in again to change your avatar.';
      expired = true;
      onExpired();
    } else if (status === 200) {
      showAvatar(avatar);
      editAvatar(false);
      avatarStatus.textContent = 'Avatar saved.';
    } else {
      avatarStatus.textContent = status === 429 ? 'Too many attempts. Wait a few minutes, then try again.'
        : 'Couldn’t save your avatar. Check your connection and try again.';
      choices.find(choice => choice.checked)?.focus();
    }
  });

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
    const actions = document.createElement('div');
    actions.className = 'profile-game-actions';
    if (hasSeat(game.id)) {
      const link = document.createElement('a');
      link.className = 'profile-continue';
      link.href = `/?game=${encodeURIComponent(game.id)}`;
      link.textContent = 'Continue';
      link.setAttribute('aria-label', game.opponent ? `Continue game against ${game.opponent}` : `Continue game started ${date}`);
      actions.append(link);
    }
    if (game.canDiscard) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'profile-continue profile-discard';
      button.textContent = 'Discard';
      button.setAttribute('aria-label', `Discard game created ${date}`);
      button.addEventListener('click', () => void discard(game.id, button));
      actions.append(button);
    }
    if (actions.childElementCount) state.append(actions);
    return row;
  }

  async function discard(id: string, button: HTMLButtonElement) {
    if (button.hasAttribute('aria-disabled') || !window.confirm('Discard this game? Its invite link will stop working.')) return;
    const name = shown;
    button.setAttribute('aria-disabled', 'true');
    discardStatus.textContent = 'Discarding game…';
    const { status: result } = await accountRequest(`/api/rooms/${encodeURIComponent(id)}`, 'DELETE');
    if (name !== shown) return;
    button.removeAttribute('aria-disabled');
    if (result === 401) {
      expired = true;
      onExpired();
    } else if (result === 200 || result === 404 || result === 409) {
      discardStatus.textContent = result === 200 ? 'Game discarded.' : result === 404
        ? 'This game is no longer available.'
        : 'Your opponent already joined. The game wasn’t discarded.';
      if (document.activeElement === button) discardStatus.focus();
      if (result !== 409) button.closest('tr')?.remove();
      else button.remove();
      if (!loading && retry.hidden) updateGameSummary();
      await refreshActive();
    } else {
      discardStatus.textContent = result === 429 ? 'Too many attempts. Wait a few minutes, then try again.'
        : 'Couldn’t discard the game. Check your connection and try again.';
    }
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

  function updateGameSummary() {
    const total = rows.childElementCount;
    const ongoing = activeRows.childElementCount > 0;
    activePanel.hidden = !ongoing;
    table.hidden = total === 0;
    create.hidden = total > 0 || ongoing;
    status.textContent = total ? showing(total)
      : ongoing ? 'Your games appear here once they finish.'
      : 'No games yet. Games you create or join while signed in appear here.';
  }

  async function refreshActive() {
    const id = ++activeGeneration;
    const response = await accountRequest('/api/profile');
    if (id !== activeGeneration) return;
    if (response.status === 401) {
      expired = true;
      onExpired();
    } else {
      const body = response.body as ProfileResponse | null;
      if (response.status === 200 && Array.isArray(body?.active)) {
        showActive(body.active, body.moreActive === true);
        if (!loading && retry.hidden) updateGameSummary();
      } else {
        discardStatus.textContent += ' Reload your profile to refresh the active games list.';
      }
    }
  }

  async function load(before: string | null) {
    const id = ++generation;
    loading = true;
    retry.hidden = true;
    if (before) {
      more.setAttribute('aria-disabled', 'true');
      more.textContent = 'Loading older games…';
    } else status.textContent = 'Loading your games…';
    const response = await accountRequest(`/api/profile${before ? `?before=${encodeURIComponent(before)}` : ''}`);
    const body = response.status === 200 ? response.body as ProfileResponse | null : null;
    if (id !== generation) return;
    loading = false;
    more.removeAttribute('aria-disabled');
    more.textContent = 'Show older games';
    if (response.status === 401) {
      expired = true;
      onExpired();
      return;
    }
    const hadFocus = document.activeElement === more || document.activeElement === retry;
    if (!body || !Array.isArray(body.games) || !Number.isInteger(body.rating) || !isPieceType(body.avatar)) {
      failedPage = before;
      status.textContent = before
        ? 'Couldn’t load older games. Check your connection and try again.'
        : 'Couldn’t load your profile. Check your connection and try again.';
      more.hidden = true;
      retry.hidden = false;
      if (hadFocus) retry.focus();
      return;
    }
    if (!before) showAvatar(body.avatar);
    ratingValue.textContent = String(body.rating);
    rating.hidden = false;
    if (body.record) summary.textContent = recordSummary(body.record);
    if (body.active) showActive(body.active, body.moreActive === true);
    rows.append(...body.games.map(renderFinished));
    next = body.next;
    more.hidden = !next;
    updateGameSummary();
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
    activeGeneration++;
    loading = false;
    shown = name;
    next = failedPage = null;
    rows.replaceChildren();
    activeRows.replaceChildren();
    activeStatus.textContent = '';
    discardStatus.textContent = '';
    activePanel.hidden = table.hidden = retry.hidden = more.hidden = create.hidden = true;
    status.textContent = '';
    rating.hidden = true;
    ratingValue.textContent = '';
    portrait.hidden = changeAvatar.hidden = avatarForm.hidden = true;
    changeAvatar.setAttribute('aria-expanded', 'false');
    avatarStatus.textContent = '';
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
