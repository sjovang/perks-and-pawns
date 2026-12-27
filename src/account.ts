import { isValidUsername, USERNAME_RULES } from './username';

type Provider = { id: string; name: string };
type Session = { providers: Provider[]; user: { username: string | null } | null };

const signInNotices: Record<string, string> = {
  cancelled: 'Sign-in was cancelled.',
  failed: 'Couldn’t sign you in. Try again in a moment.',
  throttled: 'Too many sign-in attempts. Wait a few minutes, then try again.',
};

function query<T extends Element>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

async function call(path: string, method = 'GET', body?: unknown): Promise<{ status: number; body: unknown }> {
  try {
    const response = await fetch(path, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      cache: 'no-store',
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  } catch {
    return { status: 0, body: null };
  }
}

/** Sign-in, first-time username dialog and profile controls. `currentGame` lets sign-in return players to their game. */
export function initAccount(currentGame: () => string | null): void {
  const signInLinks = query<HTMLElement>('#sign-in-links');
  const profileButton = query<HTMLButtonElement>('#profile-button');
  const notice = query<HTMLElement>('#auth-notice');
  const usernameDialog = query<HTMLDialogElement>('#username-dialog');
  const usernameForm = query<HTMLFormElement>('#username-form');
  const usernameInput = query<HTMLInputElement>('#username-input');
  const usernameStatus = query<HTMLElement>('#username-status');
  const usernameSubmit = query<HTMLButtonElement>('#username-submit');
  const usernameSignOut = query<HTMLButtonElement>('#username-sign-out');
  const profileDialog = query<HTMLDialogElement>('#profile-dialog');
  const profileName = query<HTMLElement>('#profile-username');
  const profileStatus = query<HTMLElement>('#profile-status');
  const profileMain = query<HTMLElement>('#profile-main');
  const deleteConfirm = query<HTMLElement>('#profile-delete-confirm');
  const deleteCancel = query<HTMLButtonElement>('#profile-delete-cancel');
  const deleteConfirmButton = query<HTMLButtonElement>('#profile-delete-confirm-button');
  const profileSignOut = query<HTMLButtonElement>('#profile-sign-out');
  const profileDelete = query<HTMLButtonElement>('#profile-delete');

  let session: Session = { providers: [], user: null };
  let loaded = false;
  let prompted = false;
  let noticeTimer: number | undefined;

  function say(message: string) {
    notice.textContent = message;
    clearTimeout(noticeTimer);
    noticeTimer = window.setTimeout(() => { notice.textContent = ''; }, 8000);
  }

  function render() {
    const { providers, user } = session;
    signInLinks.replaceChildren(...(user ? [] : providers.map(provider => {
      const link = document.createElement('a');
      link.className = 'text-button room-link';
      link.textContent = `Sign in with ${provider.name}`;
      const target = () => {
        const game = currentGame();
        return `/api/auth/${encodeURIComponent(provider.id)}/login${game ? `?game=${encodeURIComponent(game)}` : ''}`;
      };
      link.href = target();
      link.addEventListener('click', () => { link.href = target(); });
      return link;
    })));
    profileButton.hidden = !user;
    if (user) {
      profileButton.textContent = user.username ?? 'Choose username';
      if (user.username) profileButton.setAttribute('aria-label', `Profile for ${user.username}`);
      else profileButton.removeAttribute('aria-label');
    }
    if (user && user.username === null && !prompted) {
      prompted = true;
      openUsername();
    }
  }

  async function refresh() {
    const { status, body } = await call('/api/auth/session');
    const next = body as Session | null;
    if (status === 200 && next && Array.isArray(next.providers)) session = next;
    else if (!loaded) session = { providers: [], user: null };
    loaded = true;
    render();
  }

  function openUsername() {
    usernameInput.value = '';
    usernameInput.removeAttribute('aria-invalid');
    usernameStatus.textContent = '';
    if (!usernameDialog.open) usernameDialog.showModal();
    usernameInput.focus();
  }

  function openProfile() {
    profileName.textContent = session.user?.username ?? '';
    profileStatus.textContent = '';
    profileMain.hidden = false;
    deleteConfirm.hidden = true;
    profileDialog.showModal();
  }

  async function signOut(status: HTMLElement, buttons: HTMLButtonElement[]) {
    status.textContent = 'Signing out…';
    for (const button of buttons) button.disabled = true;
    const { status: code } = await call('/api/auth/logout', 'POST');
    for (const button of buttons) button.disabled = false;
    if (code !== 200) {
      status.textContent = 'Couldn’t sign out. Check your connection and try again.';
      return;
    }
    usernameDialog.close();
    profileDialog.close();
    session = { ...session, user: null };
    render();
    say('You’re signed out.');
  }

  profileButton.addEventListener('click', () => (session.user?.username ? openProfile() : openUsername()));
  // Choosing a username is part of first sign-in, so Escape does not dismiss the dialog; Sign out is the other way out.
  usernameDialog.addEventListener('cancel', event => event.preventDefault());
  profileDialog.addEventListener('click', event => { if (event.target === profileDialog) profileDialog.close(); });
  usernameSignOut.addEventListener('click', () => void signOut(usernameStatus, [usernameSignOut, usernameSubmit]));
  profileSignOut.addEventListener('click', () => void signOut(profileStatus, [profileSignOut, profileDelete]));

  usernameForm.addEventListener('submit', event => {
    event.preventDefault();
    const username = usernameInput.value.trim();
    const fail = (message: string) => {
      usernameStatus.textContent = message;
      usernameInput.setAttribute('aria-invalid', 'true');
      usernameInput.focus();
    };
    if (!isValidUsername(username)) return fail(USERNAME_RULES);
    usernameInput.removeAttribute('aria-invalid');
    usernameStatus.textContent = 'Saving…';
    usernameSubmit.disabled = true;
    void (async () => {
      const { status } = await call('/api/auth/username', 'POST', { username });
      usernameSubmit.disabled = false;
      if (status === 200) {
        usernameDialog.close();
        session = { ...session, user: { username } };
        render();
        say(`Welcome, ${username}. Your profile is ready.`);
        profileButton.focus();
      } else if (status === 409) fail('That username is taken. Try another.');
      else if (status === 422) fail('That username isn’t available. Try a different one.');
      else if (status === 400) fail(USERNAME_RULES);
      else if (status === 401) {
        usernameDialog.close();
        say('Your sign-in expired. Sign in again to choose a username.');
        await refresh();
      } else if (status === 429) fail('Too many attempts. Wait a few minutes, then try again.');
      else fail('Couldn’t save your username. Check your connection and try again.');
    })();
  });

  profileDelete.addEventListener('click', () => {
    profileStatus.textContent = '';
    profileMain.hidden = true;
    deleteConfirm.hidden = false;
    deleteCancel.focus();
  });
  deleteCancel.addEventListener('click', () => {
    deleteConfirm.hidden = true;
    profileMain.hidden = false;
    profileDelete.focus();
  });
  deleteConfirmButton.addEventListener('click', () => {
    profileStatus.textContent = 'Deleting your account…';
    deleteConfirmButton.disabled = deleteCancel.disabled = true;
    void (async () => {
      const { status } = await call('/api/auth/account', 'DELETE');
      deleteConfirmButton.disabled = deleteCancel.disabled = false;
      if (status !== 200 && status !== 401) {
        profileStatus.textContent = 'Couldn’t delete your account. Check your connection and try again.';
        return;
      }
      profileDialog.close();
      session = { ...session, user: null };
      render();
      say(status === 200 ? 'Your account was deleted.' : 'Your sign-in had already expired.');
    })();
  });

  const url = new URL(location.href);
  const signin = url.searchParams.get('signin');
  if (signin !== null) {
    url.searchParams.delete('signin');
    history.replaceState(null, '', url);
    say(signInNotices[signin] ?? signInNotices.failed);
  }
  void refresh();
}
