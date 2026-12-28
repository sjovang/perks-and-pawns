import { call, signInLink, type Session } from './account';
import { seatKey } from './profile';
import type { ChallengeSeat, ChallengeView } from '../server/challenges';

export type ChallengeOptions = {
  id: string;
  /** Opens the game once the player holds a seat in it. */
  onSeat: (seat: { id: string; token: string | null }) => void;
  /** Re-reads the session after signing out from the panel. */
  onSignedOut: () => void;
};

function query<T extends Element>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

/**
 * A challenge sent with Discord's `/challenge` command. Opening the link never claims a seat: the challenged player
 * signs in with the invited Discord account and accepts explicitly.
 */
export function initChallenge({ id, onSeat, onSignedOut }: ChallengeOptions): { update: (session: Session) => void } {
  const panel = query<HTMLElement>('#challenge');
  const message = query<HTMLElement>('#challenge-message');
  const accept = query<HTMLButtonElement>('#challenge-accept');
  const signIn = query<HTMLElement>('#challenge-sign-in');
  const retry = query<HTMLButtonElement>('#challenge-retry');
  const cancel = query<HTMLButtonElement>('#challenge-cancel');
  const signOut = query<HTMLButtonElement>('#challenge-sign-out');
  let session: Session | null = null;
  let busy = false;
  panel.hidden = false;

  function show(text: string, controls: { accept?: string; signIn?: boolean; retry?: boolean; cancel?: boolean; signOut?: boolean } = {}) {
    message.textContent = text;
    accept.hidden = !controls.accept;
    if (controls.accept) accept.textContent = controls.accept;
    const discord = session?.providers.find(provider => provider.id === 'discord');
    signIn.replaceChildren(...(controls.signIn && discord ? [signInLink(discord, () => `?challenge=${encodeURIComponent(id)}`, 'power-confirm room-link')] : []));
    retry.hidden = !controls.retry;
    cancel.hidden = !controls.cancel;
    signOut.hidden = !controls.signOut;
  }

  const failure = (status: number, fallback: string) => {
    if (status === 401) return void load();
    if (status === 404) return show('This challenge doesn’t exist or was removed. Ask your friend to send a new one with /challenge.');
    if (status === 403) return show('This challenge was sent to a different Discord account. Sign out, then sign in with the account that was challenged.', { signOut: true });
    if (status === 410) return show('This challenge is no longer open. Ask your friend to send a new one with /challenge.');
    if (status === 429) return show('Too many attempts in a short time. Wait a few minutes, then try again.', { retry: true });
    show(fallback, { retry: true });
  };

  async function load() {
    if (!session) return;
    const discord = session.providers.some(provider => provider.id === 'discord');
    if (!session.user) {
      if (!discord) return show('Discord sign-in isn’t available on this server, so this challenge can’t be answered here.');
      return show('Sign in with Discord to answer this challenge. Use the Discord account it was sent to.', { signIn: true });
    }
    if (session.user.username === null) return show('Choose a username to finish signing in, then answer the challenge.');
    show('Checking the challenge…');
    const { status, body } = await call(`/api/challenges/${encodeURIComponent(id)}`);
    if (status !== 200) return failure(status, 'Couldn’t load this challenge. Check your connection and try again.');
    const view = body as ChallengeView;
    if (!view.role) return failure(403, '');
    if (view.state === 'cancelled') return show(view.role === 'host' ? 'You cancelled this challenge.' : 'Your friend cancelled this challenge.');
    if (view.game) {
      const token = localStorage.getItem(seatKey(view.game));
      if (token) return onSeat({ id: view.game, token });
      return show('You already accepted this challenge in another browser. Open the game here to continue; the other browser will lose access to your seat.', { accept: 'Open game here' });
    }
    if (view.state === 'expired') return show('This challenge expired. Ask your friend to send a new one with /challenge.');
    if (view.role === 'host') {
      if (view.opponentJoined) return show('Your friend accepted your challenge. Take your seat to start the game.', { accept: 'Take your seat' });
      return show('You sent this challenge. Take your seat now; your friend joins when they accept. You can cancel until they do.', { accept: 'Take your seat', cancel: true });
    }
    show(view.hostJoined ? 'You’ve been challenged to a game of Perks & Pawns, and your challenger is waiting.' : 'You’ve been challenged to a game of Perks & Pawns.', { accept: 'Accept challenge' });
  }

  async function act(work: () => Promise<void>) {
    if (busy) return;
    busy = true;
    accept.disabled = cancel.disabled = retry.disabled = signOut.disabled = true;
    try {
      await work();
    } finally {
      busy = false;
      accept.disabled = cancel.disabled = retry.disabled = signOut.disabled = false;
    }
  }

  accept.addEventListener('click', () => void act(async () => {
    message.textContent = 'Taking your seat…';
    const { status, body } = await call(`/api/challenges/${encodeURIComponent(id)}/accept`, 'POST');
    if (status !== 200) return failure(status, 'Couldn’t accept the challenge. Check your connection and try again.');
    const seat = body as ChallengeSeat;
    localStorage.setItem(seatKey(seat.id), seat.token);
    onSeat({ id: seat.id, token: seat.token });
  }));
  cancel.addEventListener('click', () => void act(async () => {
    message.textContent = 'Cancelling the challenge…';
    const { status } = await call(`/api/challenges/${encodeURIComponent(id)}`, 'DELETE');
    if (status === 409) return show('Your friend already accepted. Open the game to play.', { accept: 'Open game' });
    if (status !== 200) return failure(status, 'Couldn’t cancel the challenge. Check your connection and try again.');
    show('You cancelled this challenge. Your friend will see that it’s no longer open.');
  }));
  retry.addEventListener('click', () => void act(load));
  signOut.addEventListener('click', () => void act(async () => {
    message.textContent = 'Signing out…';
    const { status } = await call('/api/auth/logout', 'POST');
    if (status !== 200) return show('Couldn’t sign out. Check your connection and try again.', { signOut: true });
    onSignedOut();
  }));

  return {
    update(next) {
      session = next;
      void act(load);
    },
  };
}
