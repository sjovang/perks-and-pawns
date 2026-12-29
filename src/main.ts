import '@fontsource/dm-mono/latin-400.css';
import '@fontsource/dm-mono/latin-500.css';
import '../styles.css';
import { boardBorder, completesPromotion, INITIAL_BOARD_SIZE, pawnStartRow, promotions, type Board, type MoveInput, type Piece, type Side, type Square } from './game';
import { isAreaPower, previewPowerArea, radarOptions, reconcilePowerStage, type BoardPowerTarget, type PowerStage } from './power-interaction';
import { isUntargetedPower, powerDetails, squareFile, squareName, squareRank, type PowerId } from './powerups';
import type { MatchAction } from './online-match';
import type { ActionResult, ConfirmedMove, GameStore, PlayerView as RoomView, RoomAction, SeatPlayer } from '../server/store';
import { isReactionEmoji, REACTIONS, REACTION_COOLDOWN_MS, type Reaction, type ReactionEmoji } from './reactions';
import { reactionIcon } from './reaction-icon';
import { canAnimateLanding, matchFeedback, orientedIndex, pieceBadges, resizeBoardFocus, sameSquare, stepBoardFocus } from './board-view';
import { GameSound } from './game-sound';
import { sprite } from './piece-art';
import { cardBack, renderPowerCard } from './power-card';
import { renderShowcase } from './showcase';
import { initAccount } from './account';
import { initProfile, seatKey } from './profile';
import { initChallenge } from './challenge';

type PlayerView = Omit<RoomView, 'opponentReaction'>;

function element<T extends Element>(selector: string): T {
  const result = document.querySelector<T>(selector);
  if (!result) throw new Error(`Missing element: ${selector}`);
  return result;
}

const boardElement = element<HTMLDivElement>('#board');
const boardViewport = element<HTMLDivElement>('#board-viewport');
const boardFrame = element<HTMLDivElement>('#board-frame');
const boardRanks = boardFrame.querySelectorAll<HTMLDivElement>('.board-ranks');
const boardFiles = boardFrame.querySelectorAll<HTMLDivElement>('.board-files');
const leftBoardRanks = element<HTMLDivElement>('#board-frame .board-ranks-left');
const boardTools = element<HTMLDivElement>('#board-tools');
const precisionButton = element<HTMLButtonElement>('#board-precision');
const precisionHint = element<HTMLParagraphElement>('#board-precision-hint');
const moveLayer = element<HTMLDivElement>('#board-move-layer');
const moveFeedback = element<HTMLParagraphElement>('#board-move-feedback');
const matchToolbar = element<HTMLDivElement>('#match-toolbar');
const reactionButtons = element<HTMLDivElement>('#reaction-buttons');
const ownReactionStatus = element<HTMLDivElement>('#own-reaction');
const opponentReactionStatus = element<HTMLDivElement>('#opponent-reaction');
const reactionFeedback = element<HTMLSpanElement>('#reaction-feedback');
const captureGlimpseTip = element<HTMLDivElement>('#capture-glimpse-tip');
const gameSound = new GameSound();
for (const event of ['click', 'keydown']) {
  document.addEventListener(event, event => {
    if (event.isTrusted) gameSound.unlock();
  }, { capture: true });
}
const precisionSquareWidth = 48;
const dialog = element<HTMLDialogElement>('#info-dialog');
const drawDialog = element<HTMLDialogElement>('#draw-dialog');
const rematchPanel = element<HTMLElement>('#rematch');
const rematchStatus = element<HTMLElement>('#rematch-status');
const rematchError = element<HTMLElement>('#rematch-error');
const offerRematch = element<HTMLButtonElement>('#offer-rematch');
const acceptRematch = element<HTMLButtonElement>('#accept-rematch');
const declineRematch = element<HTMLButtonElement>('#decline-rematch');
const promotionDialog = element<HTMLDialogElement>('#promotion-dialog');
const offerControl = element<HTMLElement>('#offer-control');
const perkCountdown = element<HTMLElement>('#next-perk');
const perkCount = element<HTMLElement>('#perk-count');
const perkTip = element<HTMLElement>('#perk-tip');
const concedeDialog = element<HTMLDialogElement>('#concede-dialog');
const reconnectLink = element<HTMLInputElement>('#reconnect-link');
const offerDrawButton = element<HTMLButtonElement>('#offer-draw');
const feedbackDialog = element<HTMLDialogElement>('#feedback-dialog');
const feedbackForm = element<HTMLFormElement>('#feedback-form');
const feedbackMessage = element<HTMLTextAreaElement>('#feedback-message');
const feedbackStatus = element<HTMLParagraphElement>('#feedback-status');
const feedbackSubmit = element<HTMLButtonElement>('#feedback-submit');
const powerDialog = element<HTMLDialogElement>('#power-dialog');
const powerCards = element<HTMLDivElement>('#power-cards');
const targetPrompt = element<HTMLElement>('#power-target-prompt');
const pregame = element<HTMLElement>('#pregame');
const pregameTitle = element<HTMLElement>('#pregame-title');
const pregameDraft = element<HTMLElement>('#pregame-draft');
const setupPanel = element<HTMLFormElement>('#game-setup');
const lobby = element<HTMLElement>('#lobby');
const game = element<HTMLElement>('.game');
const initiative = element<HTMLElement>('#initiative');
const initiativeMeter = element<HTMLElement>('#initiative-meter');
const statusHeading = element<HTMLHeadingElement>('#game-status');
const connectionStatus = element<HTMLElement>('#connection-status');
const notices = element<HTMLElement>('#room-notices');
const recoveryPanel = element<HTMLElement>('#room-recovery');
const retryButton = element<HTMLButtonElement>('#retry-room');
const createButton = element<HTMLButtonElement>('#create-game');
const invitePanel = element<HTMLElement>('#room-invite');
const inviteLink = element<HTMLInputElement>('#invite-link');
const inviteFeedback = element<HTMLElement>('#invite-feedback');
const intervalOptions = [...setupPanel.querySelectorAll<HTMLInputElement>('input[name="power-interval"]')];
const fogOptions = [...setupPanel.querySelectorAll<HTMLInputElement>('input[name="fog-of-war"]')];
const initiativeOptions = [...setupPanel.querySelectorAll<HTMLInputElement>('input[name="initiative"]')];
const variantOptions = [...setupPanel.querySelectorAll<HTMLInputElement>('input[name="variant"]')];
const setupStart = element<HTMLButtonElement>('#setup-start');
const powerReview = element<HTMLButtonElement>('#power-review');
const banConfirm = element<HTMLButtonElement>('#ban-confirm');
const powerResume = element<HTMLDivElement>('#power-resume');
const powerResumeButton = element<HTMLButtonElement>('#power-resume-button');
const powerQuadrants = element<HTMLDivElement>('#power-quadrants');
const powerActivation = element<HTMLDivElement>('#power-activation');
const powerActivate = element<HTMLButtonElement>('#power-activate');
const powerConfirmDialog = element<HTMLDialogElement>('#power-confirm-dialog');
const powerConfirmPlay = element<HTMLButtonElement>('#power-confirm-play');
const powerConfirmBack = element<HTMLButtonElement>('#power-confirm-back');
const handTray = element<HTMLElement>('#hand');
const handCards = element<HTMLUListElement>('#hand-cards');
const handHint = element<HTMLElement>('#hand-hint');
let board: Board;
let turn: Side;
let selected: Square | null;
let possibleMoves: Square[];
let lastMove: Square[];
let gameOver: boolean;
let moveNotice: string;
let banned: PowerId[];
let draft: PowerId[];
let offered: PowerId[];
let interval = 6;
let pendingPower: PowerId | null;
/** The hand position of the card being played, so duplicate cards highlight only the one chosen. */
let pendingHandIndex: number | null = null;
let targetChoices: BoardPowerTarget[];
let targetHints = new Set<string>();
let selectedPowerTarget: string | null = null;
let powerStage: PowerStage | null = null;
let phase: 'setup' | 'ban' | 'choice' | 'target' | 'playing';
let remote: PlayerView | null = null;
const onProfilePage = location.pathname === '/profile';
let roomId = onProfilePage ? null : new URLSearchParams(location.search).get('game');
let secret = roomId ? localStorage.getItem(seatKey(roomId)) : null;
const challengeId = onProfilePage || roomId !== null ? null : new URLSearchParams(location.search).get('challenge');
let sending = false;
let starting = false;
let polling: number | undefined;
let requestGeneration = 0;
let cancelLanding: (() => void) | null = null;
let pendingLanding: { move: ConfirmedMove; before: { size: number; side: Side; moveCount: number } } | null = null;
let landingNotice: { message: string; moveCount: number } | null = null;
let boardFocus: Square | null = null;
let renderedSize = 0;
let renderedSide: Side | undefined;
let isMoving = false;
let drag: {
  pointerId: number;
  startX: number;
  startY: number;
  source: SVGElement;
  preview: SVGElement;
  moved: boolean;
} | null = null;

function clearInteraction() {
  captureGlimpseTip.hidePopover();
  cancelDrag();
  cancelLanding?.();
  moveLayer.replaceChildren();
  pendingLanding = null;
  landingNotice = null;
  selected = null;
  possibleMoves = [];
  lastMove = [];
  resetPowerTarget();
  if (promotionDialog.open) promotionDialog.close();
  if (powerDialog.open) powerDialog.close();
  if (powerConfirmDialog.open) powerConfirmDialog.close();
}

function setPowerHeading(title: string, description: string) {
  element<HTMLElement>('#power-title').textContent = title;
  element<HTMLElement>('#power-description').textContent = description;
}

function resetNotice(view: PlayerView) {
  if (!view.pendingResets) return '';
  const count = view.pendingResets === 1 ? 'The power-up pool has reset.' : `The power-up pool has reset ${view.pendingResets} times since your last choice.`;
  return `${count} Both bans still apply.`;
}

function renderPowerChoice(stage: PowerStage) {
  const banning = stage.kind === 'ban';
  banConfirm.hidden = !banning;
  powerReview.hidden = banning;
  powerCards.dataset.kind = stage.kind;
  powerCards.replaceChildren();
  setPowerHeading(banning ? `${banned.length === 0 ? 'White' : 'Black'}: ban a power` : `${turn === 'white' ? 'White' : 'Black'}: pick a perk`,
    banning ? 'Compare the five powers, then confirm one to remove from this game.'
      : 'Add one card to your hand. Your opponent sees only that you picked a perk, until you play it.');
  setText(element('#power-reset'), banning || !remote ? '' : resetNotice(remote));
  for (const id of banning ? draft : offered) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.power = id;
    button.disabled = banning && banned.includes(id);
    const { heading } = renderPowerCard(button, id);
    if (banning) {
      const badge = document.createElement('span');
      badge.className = 'power-card-state';
      if (button.disabled) badge.textContent = 'Banned by White';
      else {
        badge.textContent = 'Selected';
        badge.setAttribute('aria-hidden', 'true');
      }
      heading.append(badge);
    }
    button.addEventListener('click', () => {
      if (powerStage !== stage || stage.mode !== 'dialog' || stage.pending || sending) return;
      if (banning) {
        stage.ban = id;
        stage.error = '';
        updatePowerControls();
      } else void submitPowerAction({ type: 'pick', id });
    });
    powerCards.appendChild(button);
  }
}

function setPowerButtonPending(button: HTMLButtonElement, pending: boolean) {
  if (pending) button.setAttribute('aria-disabled', 'true');
  else button.removeAttribute('aria-disabled');
}

function updatePowerControls() {
  const stage = powerStage;
  const pending = stage?.pending ?? false;
  const targeting = stage?.mode === 'target';
  const untargeted = targeting && pendingPower !== null && isUntargetedPower(pendingPower);
  const previewing = targeting && isAreaPower(pendingPower);
  const error = stage?.error ?? '';
  powerResume.hidden = stage?.mode !== 'review';
  // Untargeted cards confirm in a modal so the board keeps its place; targeted cards keep the board usable.
  targetPrompt.hidden = !targeting || untargeted;
  powerActivation.hidden = !previewing;
  for (const option of [...intervalOptions, ...fogOptions, ...initiativeOptions, ...variantOptions]) option.disabled = pending;
  setupStart.textContent = pending && stage?.kind === 'setup' ? 'Saving settings…' : 'Save settings';
  setPowerButtonPending(setupStart, pending);
  setText(element('#setup-error'), stage?.kind === 'setup' ? error : '');
  banConfirm.disabled = !stage?.ban;
  banConfirm.textContent = pending && stage?.kind === 'ban' ? 'Confirming…' : 'Confirm ban';
  setPowerButtonPending(banConfirm, pending);
  for (const card of powerCards.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')) {
    if (stage?.kind === 'ban') card.setAttribute('aria-pressed', String(card.dataset.power === stage.ban));
    setPowerButtonPending(card, pending);
  }
  if (previewing && pendingPower) {
    const power = powerDetails(pendingPower);
    powerActivate.textContent = pending ? 'Activating…' : `Activate ${power.name}`;
    powerActivate.disabled = selectedPowerTarget === null;
    setPowerButtonPending(powerActivate, pending);
    for (const button of powerQuadrants.querySelectorAll<HTMLButtonElement>('button')) {
      button.setAttribute('aria-pressed', String(button.value === selectedPowerTarget));
      setPowerButtonPending(button, pending);
    }
  }
  if (untargeted && pendingPower) {
    powerConfirmPlay.textContent = pending ? 'Activating…' : `Activate ${powerDetails(pendingPower).name}`;
    setPowerButtonPending(powerConfirmPlay, pending);
    setPowerButtonPending(powerConfirmBack, pending);
    if (!powerConfirmDialog.open) {
      powerConfirmDialog.showModal();
      powerConfirmPlay.focus();
    }
  } else if (powerConfirmDialog.open) powerConfirmDialog.close();
  setPowerButtonPending(element<HTMLButtonElement>('#power-back'), pending);
  element<HTMLElement>('#power-error').textContent = targeting ? '' : error;
  element<HTMLElement>('#power-target-error').textContent = targeting && !previewing && !untargeted ? error : '';
  element<HTMLElement>('#power-activation-error').textContent = previewing ? error : '';
  element<HTMLElement>('#power-confirm-error').textContent = untargeted ? error : '';
  renderHand();
}

function openPowerChoice(returnTo?: PowerId) {
  if (powerStage?.kind !== 'ban' && powerStage?.kind !== 'choice') return;
  powerStage.mode = 'dialog';
  updatePowerControls();
  if (!powerDialog.open) {
    if (powerStage.kind === 'ban') {
      pregameDraft.append(powerDialog);
      powerDialog.show();
      element<HTMLElement>('#power-title').focus();
      return;
    }
    document.body.append(powerDialog);
    powerDialog.showModal();
  }
  const id = returnTo ?? powerStage.ban;
  const card = id ? powerCards.querySelector<HTMLButtonElement>(`[data-power="${id}"]:not(:disabled)`) : null;
  (card ?? powerCards.querySelector<HTMLButtonElement>('button:not(:disabled)'))?.focus();
}

function reviewBoard() {
  if (powerStage?.kind !== 'choice' || powerStage.mode !== 'dialog' || !powerDialog.open) return;
  powerStage.mode = 'review';
  powerDialog.close();
  updatePowerControls();
  powerResumeButton.focus();
}

function resetPowerTarget() {
  pendingPower = null;
  pendingHandIndex = null;
  targetChoices = [];
  targetHints.clear();
  selectedPowerTarget = null;
}

function syncPowerPhase(next: PlayerView) {
  const previous = powerStage;
  powerStage = reconcilePowerStage(previous, roomId, next);
  phase = powerStage?.mode === 'target' ? 'target' : next.phase === 'over' ? 'playing' : next.phase;
  if (powerStage === previous) return false;
  if (powerDialog.open) powerDialog.close();
  resetPowerTarget();
  if (powerStage?.kind === 'ban' || powerStage?.kind === 'choice') renderPowerChoice(powerStage);
  updatePowerControls();
  return !!powerStage;
}

async function submitPowerAction(action: Extract<MatchAction, { type: 'setup' | 'ban' | 'pick' | 'power' }>) {
  const stage = powerStage;
  if (!stage || stage.pending || sending || !roomId) return;
  stage.pending = true;
  stage.error = '';
  updatePowerControls();
  await sendAction(action, error => {
    if (powerStage !== stage) return;
    const status = (error as { status?: number } | null)?.status;
    const rejected = status === 400 || status === 409;
    stage.pending = false;
    stage.error = rejected ? {
      setup: 'Could not save these settings. Check your choices and try again.',
      ban: 'Could not confirm this ban. Try again or select another card.',
      pick: 'Could not pick this perk. Try again or choose the other card.',
      power: 'Could not play this perk. Try again or go back to your hand.',
    }[action.type] : status === 401 || status === 404
      ? 'This game is no longer available from this seat.'
      : 'Could not reach the game. Check your connection and try again.';
    updatePowerControls();
    if (!rejected) showError(error);
  });
}

const targetInstructions: Partial<Record<PowerId, string>> = {
  upgrade: 'Choose one of your highlighted pawns to upgrade.',
  sub: 'Choose a highlighted square where one of your pawns was captured.',
  scout: 'Choose a square to preview the 3 × 3 reveal. Then activate Scout.',
  sentry: 'Choose one of your highlighted pieces to reveal the squares it attacks.',
  radar: 'Choose a quadrant to preview the scan. Radar counts pieces without revealing their positions.',
  watch: 'Choose a highlighted piece to preview the 5 × 5 reveal. Then activate Night Watch.',
  smoke: 'Choose one of your highlighted pieces to conceal.',
  decoy: 'Choose a highlighted visible empty square for your decoy.',
  fortify: 'Choose one of your highlighted pieces to protect.',
  leap: 'Choose one of your highlighted knights.',
  march: 'Choose one of your highlighted rooks.',
  shift: 'Choose one of your highlighted rooks.',
  crossroads: 'Choose where the rank and file cross to preview the reveal. Then activate Crossroads.',
  'field-promotion': "Choose one of your pawns on the opponent's half to turn it into a knight.",
  detour: 'Choose one of your highlighted bishops.',
  'bank-shot': 'Choose one of your highlighted bishops.',
  backstrike: 'Choose one of your highlighted pawns.',
};

/** Starts playing a card from your hand. Untargeted cards wait for an explicit Activate. */
function beginPowerTarget(id: PowerId, choices: BoardPowerTarget[], handIndex: number) {
  if (powerStage?.kind !== 'play' || powerStage.pending || !remote) return;
  powerStage.mode = 'target';
  powerStage.error = '';
  pendingPower = id;
  pendingHandIndex = handIndex;
  phase = 'target';
  selected = null;
  possibleMoves = [];
  targetChoices = choices;
  targetHints = new Set(id === 'radar' ? [] : choices.map(({ square }) => square.join(',')));
  const power = powerDetails(id);
  if (isUntargetedPower(id)) {
    const card = element<HTMLElement>('#power-confirm-card');
    card.replaceChildren();
    renderPowerCard(card, id, power).description.id = 'power-confirm-effect';
    element<HTMLElement>('#power-confirm-note').textContent = remote.checked
      ? 'Your king is in check. Your move must still get it to safety.' : 'Your regular move comes after.';
  }
  element<HTMLElement>('#power-target-name').textContent = `Play ${power.name}`;
  element<HTMLElement>('#power-target-effect').textContent = power.description;
  element<HTMLElement>('#power-target-instruction').textContent = 'piece' in power
    ? `Choose a highlighted ${power.piece} to see your private preview.`
    : targetInstructions[id] ?? 'Choose a square on the board.';
  element<HTMLElement>('#power-target-selection').textContent = id === 'radar' ? 'Choose a quadrant to scan.' : 'Choose a square above.';
  powerQuadrants.hidden = id !== 'radar';
  powerQuadrants.replaceChildren();
  if (id === 'radar') {
    for (const { value, label, position } of radarOptions(choices, remote.side)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.value = value;
      const name = document.createElement('strong');
      const placement = document.createElement('span');
      name.textContent = label;
      placement.textContent = position;
      button.append(name, placement);
      button.addEventListener('click', () => selectPowerTarget(value));
      powerQuadrants.append(button);
    }
  }
  updatePowerControls();
  render();
  if (isUntargetedPower(id)) powerConfirmPlay.focus();
  else if (id === 'radar') powerQuadrants.querySelector('button')?.focus();
  else focusSquare(...choices[remote.side === 'black' ? choices.length - 1 : 0].square);
}

function returnToHand() {
  if (powerStage?.kind !== 'play' || powerStage.mode !== 'target' || powerStage.pending) return;
  const index = pendingHandIndex;
  powerStage.mode = 'hand';
  powerStage.error = '';
  phase = 'playing';
  resetPowerTarget();
  updatePowerControls();
  render();
  handCards.querySelector<HTMLButtonElement>(`[data-index="${index}"]`)?.focus();
}

function choosePowerTarget(r: number, c: number) {
  if (powerStage?.mode !== 'target' || powerStage.pending || !pendingPower || pendingPower === 'radar') return;
  const choice = targetChoices.find(({ square }) => square[0] === r && square[1] === c);
  if (!choice) {
    powerStage.error = 'This square can’t be used. Choose a highlighted one, or go back to your hand.';
    updatePowerControls();
    return;
  }
  selectPowerTarget(choice.value);
}

function selectPowerTarget(value: string) {
  if (!remote || powerStage?.mode !== 'target' || powerStage.pending || !pendingPower) return;
  const choice = targetChoices.find(target => target.value === value);
  if (!choice) return;
  if (!isAreaPower(pendingPower)) {
    void submitPowerAction({ type: 'power', id: pendingPower, target: value });
    return;
  }
  selectedPowerTarget = value;
  powerStage.error = '';
  const count = previewPowerArea(pendingPower, board.length, choice, targetChoices).size;
  const label = pendingPower === 'radar'
    ? `${radarOptions(targetChoices, remote.side).find(option => option.value === value)!.label} quadrant`
    : pendingPower === 'crossroads'
      ? `file ${squareFile(board.length, choice.square[1])} and rank ${squareRank(board.length, choice.square[0])} (${count} squares)`
      : `${count} squares around ${squareName(board.length, ...choice.square)}`;
  element<HTMLElement>('#power-target-selection').textContent = `Preview: ${label}.`;
  updatePowerControls();
  highlightPowerArea();
}

function sideName(side: Side): string {
  return side === 'white' ? 'White' : 'Black';
}

function setText(element: HTMLElement, text: string) {
  if (element.textContent !== text) element.textContent = text;
}

function renderInitiative(view: PlayerView) {
  const score = view.initiative;
  initiative.hidden = score === null;
  if (score === null) return;

  initiativeMeter.style.setProperty('--initiative-position', `${(score + 5) * 10}%`);
  initiativeMeter.setAttribute('aria-valuenow', String(score));
  initiativeMeter.setAttribute('aria-valuetext', score < 0 ? 'White ahead' : score > 0 ? 'Black ahead' : 'Even');
}

function roomStatus(view: PlayerView): [heading: string, detail: string] {
  const ownTurn = view.side === view.turn;
  const opponent = sideName(view.side === 'white' ? 'black' : 'white');
  if (view.phase === 'over') {
    const result = view.result;
    if (!result) return ['Game over', ''];
    return [result.winner ? `${sideName(result.winner)} wins` : 'Draw', {
      checkmate: 'By checkmate.', stalemate: 'By stalemate.', concession: 'By concession.', agreement: 'By agreement.',
      resignation: 'By resignation.', 'dead-position': 'Neither player can checkmate.',
      'no-mating-potential': 'The remaining player cannot checkmate.',
      threefold: 'Threefold repetition.', fivefold: 'Fivefold repetition.',
      'fifty-move': 'By the 50-move rule.', 'seventy-five-move': 'By the 75-move rule.',
    }[result.reason]];
  }
  if (view.phase === 'choice') return ownTurn
    ? ['Pick a perk', view.checked ? 'Your king is in check. Pick a perk, then get your king to safety.' : 'It goes to your hand. Your opponent won’t see which.']
    : [`${opponent} is picking a perk`, moveNotice || 'They can play perks from their hand before moving.'];
  if (ownTurn && phase === 'target' && pendingPower) {
    return [`Playing ${powerDetails(pendingPower).name}`, view.checked ? 'Your king is in check. Your move must still get it to safety.' : 'Your regular move comes after.'];
  }
  if (ownTurn && view.checked) return ['Your king is in check', moveNotice || view.notice || 'Make a move that gets your king to safety.'];
  if (ownTurn) return ['Your move', moveNotice || view.notice || (selected ? 'Choose a highlighted destination.'
    : Object.keys(view.targets).length ? 'Play any number of perks from your hand, then move.' : 'Select a piece to see its possible moves.')];
  return [`${opponent} to move`, moveNotice];
}

function renderRoomStatus(view: PlayerView) {
  const [heading, detail] = roomStatus(view);
  setText(statusHeading, heading);
  setText(element('#status-detail'), detail);
  element<HTMLAnchorElement>('#result-return').hidden = view.phase !== 'over';
  const moves = view.movesUntilPerk;
  perkCountdown.hidden = moves === null;
  setText(perkCount, moves === null ? '' : String(moves));
  setText(perkTip, moves === null ? '' : moves > 0 ? `Your next perk: ${moves} ${moves === 1 ? 'move' : 'moves'} left.`
    : view.phase === 'choice' && view.side === view.turn ? 'Your perk is ready.' : 'Your perk is due next turn.');
  const activeMatch = view.joined && view.phase !== 'over';
  matchToolbar.hidden = !activeMatch;
  if (!activeMatch) {
    ownReactionStatus.replaceChildren();
    opponentReactionStatus.replaceChildren();
  }
  element<HTMLElement>('#reconnect').hidden = !activeMatch || view.online;
  offerDrawButton.disabled = !view.canOfferDraw;
  offerControl.tabIndex = offerDrawButton.disabled ? 0 : -1;
  setText(element('#offer-tip'), view.drawOffer ? 'A draw offer is pending.'
    : `Offer a draw on your turn after picking your third perk, starting on move ${3 * view.interval + 1}.`);
  setText(element('#pool-notice'), view.phase === 'choice' && view.turn === view.side ? '' : resetNotice(view));
  setText(element('#tracking-notice'), view.trackingFrom === undefined ? ''
    : `Earlier history is incomplete. Draw tracking starts after ${view.trackingFrom} individual moves.`);
  setText(element('#draw-pending'), view.drawOffer === view.side ? 'Draw offered. Waiting for your opponent.' : '');

  for (const side of ['white', 'black'] as const) {
    const own = side === view.side;
    const player = view.players[side];
    renderSeat(side, player, own);
    const rating = element<HTMLElement>(`#${side}-rating`);
    const ratingText = player ? String(player.rating) : '';
    if (rating.dataset.value !== ratingText) {
      rating.dataset.value = ratingText;
      rating.replaceChildren(...(player ? [Object.assign(document.createElement('span'), { className: 'sr-only', textContent: 'Rating ' }), ratingText] : []));
    }
    const indicator = element<HTMLElement>(`#${side}-indicator`);
    // The perk choice belongs to the same turn as the regular move that follows it.
    const active = view.joined && (view.phase === 'playing' || view.phase === 'choice') && view.turn === side;
    const checked = active && own && view.checked;
    const offline = !own && view.joined && !view.online && view.phase !== 'over';
    const card = indicator.closest<HTMLElement>('.player')!;
    if (own && perkCountdown.parentElement !== card) card.append(perkCountdown);
    card.classList.toggle('is-turn', active && !offline);
    card.classList.toggle('in-check', checked);
    indicator.classList.toggle('in-check', checked);
    // The corner frame shows whose turn it is; screen readers still hear it.
    indicator.classList.toggle('sr-only', active && !offline && !checked);
    setText(indicator, !own && !view.joined ? 'Seat open' : offline ? 'Disconnected' : checked ? 'In check' : active ? 'To move' : '');
    element<HTMLElement>(`#${side}-status`).hidden = !player && !indicator.textContent;
    renderHandBacks(side, own || !view.joined ? 0 : view.opponentHandSize);
  }

  game.dataset.joined = String(view.joined);
  titleTruncatedNames();
}

/** The opponent's hand, face down: how many cards they hold, never which. */
function renderHandBacks(side: Side, count: number) {
  const backs = element<HTMLElement>(`#${side}-hand`);
  if (backs.dataset.count === String(count)) return;
  const grew = backs.dataset.count !== undefined && count === Number(backs.dataset.count) + 1;
  backs.dataset.count = String(count);
  backs.hidden = count === 0;
  const label = `${count} hidden ${count === 1 ? 'perk' : 'perks'} in hand`;
  backs.setAttribute('aria-label', label);
  backs.title = label;
  const fan = document.createElement('span');
  fan.className = 'hand-backs-fan';
  for (let index = 0; index < Math.min(count, 4); index++) fan.append(cardBack());
  if (grew) fan.lastElementChild?.classList.add('is-dealt');
  backs.replaceChildren(fan, Object.assign(document.createElement('span'), { className: 'hand-backs-count', textContent: String(count) }));
}

/** Shows a signed-in player's username, or the side name for a guest. Usernames are only ever set as text. */
function renderSeat(side: Side, player: SeatPlayer | undefined, own: boolean) {
  const seat = element<HTMLElement>(`#${side}-seat`);
  const username = player?.username;
  const key = JSON.stringify([username, player?.avatar, own]);
  if (seat.dataset.key === key) return;
  seat.dataset.key = key;
  element(`#${side}-avatar`).innerHTML = sprite({ side, type: player?.avatar ?? 'pawn' });
  const parts: Node[] = [Object.assign(document.createElement('span'), { className: 'player-name', textContent: username ?? sideName(side) })];
  if (username) parts.unshift(Object.assign(document.createElement('span'), { className: 'sr-only', textContent: `${sideName(side)}: ` }));
  if (own) parts.push(Object.assign(document.createElement('span'), { className: 'sr-only', textContent: ', you' }));
  seat.replaceChildren(...parts);
}

/** Clipped usernames show their full value on hover. */
function titleTruncatedNames() {
  for (const name of document.querySelectorAll<HTMLElement>('.player-name')) {
    if (name.scrollWidth > name.clientWidth) name.title = name.textContent ?? '';
    else name.removeAttribute('title');
  }
}
new ResizeObserver(titleTruncatedNames).observe(element('.players'));

function ratingNotice(view: PlayerView): string {
  const { white, black } = view.players;
  if (!view.joined || (!white && !black)) return '';
  if (view.rated) return 'Rated game. Ratings update when it ends.';
  return white && black ? 'Unrated game. Both seats belong to the same profile.'
    : 'Unrated game. Both players must be signed in before the board opens.';
}

function renderPregame(view: PlayerView) {
  const setup = powerStage?.kind === 'setup';
  const banning = view.banned.length ? 'black' : 'white';
  invitePanel.hidden = !view.host || view.challenge;
  setupPanel.hidden = !setup;
  setText(pregameTitle, setup ? 'Game setup' : !view.joined ? 'Waiting for your opponent'
    : view.phase === 'setup' ? 'Waiting for the host'
    : powerStage?.kind === 'ban' ? 'Power-up draft' : `Waiting for ${sideName(banning)} to ban a power`);
  setText(element('#pregame-detail'), setup
    ? `You’re ${sideName(view.side)}. ${view.joined ? 'Your opponent has joined.' : 'You can save settings before your opponent joins.'}`
    : !view.joined ? `Settings saved. The ban draft starts when your ${view.challenge ? 'Discord opponent accepts the challenge' : 'opponent joins'}.`
    : view.phase === 'setup' ? `You’re ${sideName(view.side)}. The ban draft follows game setup.`
    : `You’re ${sideName(view.side)}.${view.variant === 'chess960' ? ' Fischer Random start.' : ''} White moves first after both bans.`);
  setText(element('#pregame-rating'), ratingNotice(view));
}

function render() {
  if (!remote) return;
  const visible = new Set(remote.visible);
  const threatened = new Set(remote.threatened);
  const attacking = new Set(remote.attacking);
  const attackTargets = new Set(remote.attackTargets);
  const checked = remote.checked;
  const size = board.length;
  if (selected) {
    const options = renderedSize === size && phase === 'playing' && turn === remote.side ? remote.options[selected.join(',')] : undefined;
    if (!options?.length) selected = null;
    possibleMoves = options ?? [];
  }
  boardElement.classList.toggle('power-targeting', phase === 'target');
  if (phase === 'target') boardElement.setAttribute('aria-describedby', 'power-target-instruction');
  else boardElement.removeAttribute('aria-describedby');
  const focused = eventSquare(document.activeElement);
  cancelDrag();
  cancelLanding?.();
  if (!boardFocus || renderedSide !== remote.side) {
    const first = orientedIndex(0, size, remote.side);
    const pawnRank = pawnStartRow(size, remote.side);
    boardFocus = [pawnRank, orientedIndex(boardBorder(size), size, remote.side)];
    if (board[pawnRank][boardFocus[1]]?.side !== remote.side) boardFocus = [first, first];
  } else if (renderedSize !== size) {
    boardFocus = resizeBoardFocus(boardFocus, renderedSize, size);
  }
  if (renderedSize !== size || renderedSide !== remote.side) {
    boardFrame.style.setProperty('--board-size', String(size));
    boardFrame.style.setProperty('--precision-width', `${size * precisionSquareWidth}px`);
    boardElement.setAttribute('aria-rowcount', String(size));
    boardElement.setAttribute('aria-colcount', String(size));
    const axis = Array.from({ length: size }, (_, index) => orientedIndex(index, size, remote!.side));
    for (const ranks of boardRanks) {
      ranks.replaceChildren(...axis.map(r => Object.assign(document.createElement('span'), { textContent: String(squareRank(size, r)) })));
    }
    for (const files of boardFiles) {
      files.replaceChildren(...axis.map(c => Object.assign(document.createElement('span'), { textContent: squareFile(size, c) })));
    }
    renderedSize = size;
    renderedSide = remote.side;
  }
  const rows = document.createDocumentFragment();
  for (let displayRow = 0; displayRow < size; displayRow++) {
    const r = orientedIndex(displayRow, size, remote.side);
    const row = document.createElement('div');
    row.className = 'board-row';
    row.setAttribute('role', 'row');
    for (let displayCol = 0; displayCol < size; displayCol++) {
      const c = orientedIndex(displayCol, size, remote.side);
      const square = document.createElement('button');
      const piece = board[r][c];
      const hidden = !visible.has(`${r},${c}`);
      const glimpsed = remote.captureGlimpse === `${r},${c}`;
      const hiddenPiece = hidden && !glimpsed && piece?.side !== remote.side;
      const underThreat = threatened.has(`${r},${c}`);
      const threatensHidden = attacking.has(`${r},${c}`);
      const isAttackTarget = attackTargets.has(`${r},${c}`);
      const checkedKing = checked && piece?.side === remote.side && piece.type === 'king';
      const isMove = possibleMoves.some(([mr, mc]) => mr === r && mc === c);
      const isSelected = selected?.[0] === r && selected?.[1] === c;
      const isPowerTarget = phase === 'target' && targetHints.has(`${r},${c}`);
      const canDrag = phase === 'playing' && remote.joined && remote.side === turn && !gameOver && !!remote.options[`${r},${c}`]?.length;
      square.type = 'button';
      square.dataset.row = String(r);
      square.dataset.col = String(c);
      square.tabIndex = sameSquare(boardFocus, [r, c]) ? 0 : -1;
      if (hidden) {
        square.style.setProperty('--fog-x', `${displayCol / (size - 1) * 100}%`);
        square.style.setProperty('--fog-y', `${displayRow / (size - 1) * 100}%`);
      }
      square.className = `square ${(r + c) % 2 ? 'square-dark' : 'square-light'}${hidden ? ' fogged' : ''}${underThreat ? ' threatened' : ''}${threatensHidden ? ' threatening' : ''}${checkedKing ? ' in-check' : ''}${isSelected ? ' selected' : ''}${canDrag ? ' can-drag' : ''}${isMove ? ' available' : ''}${lastMove.some(([mr, mc]) => mr === r && mc === c) && !hidden ? ' last-move' : ''}`;
      square.classList.toggle('capture-glimpse', glimpsed);
      square.setAttribute('role', 'gridcell');
      square.setAttribute('aria-selected', String(isSelected));
      square.setAttribute('aria-disabled', String(phase === 'target' ? !isPowerTarget : !canDrag && !isMove));
      if (glimpsed && piece) bindCaptureGlimpseTip(square);
      const occupant = piece && !hiddenPiece ? `${piece.side} ${piece.type}` : hidden ? 'covered by fog' : isAttackTarget ? 'unseen threatened piece' : 'empty';
      square.setAttribute('aria-label', `${squareName(size, r, c)}, ${occupant}${isMove ? `, possible move${hiddenPiece ? ', outcome unknown in fog' : piece?.side === remote.side ? ', castle with this rook' : ''}` : ''}${isPowerTarget ? ', power target' : ''}${underThreat ? ', under threat from an unseen opponent' : ''}${threatensHidden ? ', threatening an unseen piece' : ''}${isAttackTarget && hidden ? ', contains an unseen threatened piece' : ''}${checkedKing ? ', in check' : ''}`);
      if (piece && !hiddenPiece) square.innerHTML = sprite(piece);
      if (isMove) square.insertAdjacentHTML('beforeend', `<span class="${piece && !hiddenPiece ? 'capture-ring' : 'move-dot'}" aria-hidden="true"></span>`);
      if (underThreat) square.insertAdjacentHTML('beforeend', '<span class="threat-marker" aria-hidden="true" title="Under threat from an unseen opponent">!</span>');
      if (threatensHidden) square.insertAdjacentHTML('beforeend', '<span class="attack-marker" aria-hidden="true" title="Threatening an unseen piece">+</span>');
      if (isAttackTarget) square.insertAdjacentHTML('beforeend', '<span class="hidden-target-marker" aria-hidden="true" title="An unseen piece is threatened here"></span>');
      if (checkedKing) square.insertAdjacentHTML('beforeend', '<span class="check-marker" aria-hidden="true">CHECK</span>');
      if (isPowerTarget && pendingPower !== 'scout' && pendingPower !== 'crossroads') square.insertAdjacentHTML('beforeend', '<span class="power-target-marker" aria-hidden="true"></span>');
      renderPieceBadges(square, pieceBadges(piece, remote.side), r, c);
      row.append(square);
    }
    rows.append(row);
  }
  captureGlimpseTip.hidePopover();
  boardElement.replaceChildren(rows);
  const precisionWasFocused = document.activeElement === precisionButton;
  updatePrecision();
  if ((focused || (precisionWasFocused && boardTools.hidden)) && !dialog.open && !powerDialog.open && !powerConfirmDialog.open) focusSquare(...boardFocus);
  updateMoveFeedback();
  renderRoomStatus(remote);
  renderHand();
}

/** Your own hand: face-up cards that can be played, any number per turn, before the regular move. */
function renderHand() {
  const view = remote;
  if (!view) return;
  const { hand } = view;
  const stage = powerStage;
  const ownTurn = view.turn === view.side;
  const choosing = stage?.kind === 'play' && stage.mode === 'hand';
  // Only an in-flight play disables the hand: the refresh after any action renders while that request is still settling.
  const busy = !!stage?.pending;
  handTray.hidden = !view.joined || view.phase === 'over' && !hand.length;
  const key = hand.join();
  if (handCards.dataset.key !== key) {
    const previous = handCards.dataset.key;
    const focusedIndex = handCards.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.index : undefined;
    handCards.dataset.key = key;
    handCards.replaceChildren(...hand.map(renderHandCard));
    // Only a freshly picked card is dealt in; loading a game or playing a card doesn't animate.
    if (previous !== undefined && key === (previous ? `${previous},${hand.at(-1)}` : hand[0])) handCards.lastElementChild?.classList.add('is-dealt');
    if (focusedIndex !== undefined) {
      (handCards.querySelector<HTMLButtonElement>(`[data-index="${focusedIndex}"]`) ?? handCards.querySelector<HTMLButtonElement>('.hand-card'))?.focus();
    }
  }
  handCards.hidden = !hand.length;
  for (const button of handCards.querySelectorAll<HTMLButtonElement>('.hand-card')) {
    const id = button.dataset.power as PowerId;
    const armed = stage?.mode === 'target' && stage.kind === 'play' && pendingHandIndex === Number(button.dataset.index);
    const blocked = choosing && !(id in view.targets);
    const available = choosing && !blocked && !busy;
    button.setAttribute('aria-pressed', String(armed));
    if (available || armed) button.removeAttribute('aria-disabled');
    else button.setAttribute('aria-disabled', 'true');
    button.classList.toggle('is-blocked', blocked);
    setText(button.querySelector<HTMLElement>('.hand-card-state')!, blocked ? 'No target now' : armed ? 'Playing' : '');
  }
  setText(handHint, view.phase === 'over' ? 'Unplayed perks stay secret.'
    : !hand.length ? 'Perks you pick wait here, face down to your opponent, until you play them.'
    : stage?.mode === 'target' ? ''
    : view.phase === 'choice' && ownTurn ? 'Pick your new perk first.'
    : !ownTurn ? 'Play these on your turn, before your move.'
    : view.drawOffer && view.drawOffer !== view.side ? 'Answer the draw offer first.'
    // The room status gives this guidance until a played card's result replaces it.
    : Object.keys(view.targets).length ? view.notice ? 'Play any number before your move.' : '' : 'None can be played right now.');
}

function renderHandCard(id: PowerId, index: number) {
  const item = document.createElement('li');
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'hand-card';
  button.dataset.power = id;
  button.dataset.index = String(index);
  const details = powerDetails(id);
  const art = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  art.classList.add('hand-card-art');
  art.setAttribute('aria-hidden', 'true');
  const illustration = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  illustration.setAttribute('href', `/power-art.svg#${'art' in details ? details.art : id}`);
  art.append(illustration);
  const label = document.createElement('span');
  label.className = 'hand-card-label';
  label.append(
    Object.assign(document.createElement('strong'), { textContent: details.name }),
    Object.assign(document.createElement('span'), { className: 'hand-card-state' }),
  );
  button.append(art, label);
  const card = document.createElement('div');
  card.className = 'power-log-card';
  card.popover = 'auto';
  card.setAttribute('role', 'tooltip');
  const { description } = renderPowerCard(card, id, details);
  description.id = `hand-card-effect-${index}`;
  button.setAttribute('aria-describedby', description.id);
  const popover = bindCardPopover(item, button, card);
  button.addEventListener('click', () => {
    const stage = powerStage;
    if (stage?.kind === 'play' && stage.mode === 'target' && pendingHandIndex === index) {
      returnToHand();
      return;
    }
    const choices = remote?.targets[id];
    if (stage?.kind !== 'play' || stage.mode !== 'hand' || stage.pending || sending || !choices) {
      popover.show();
      return;
    }
    card.hidePopover();
    beginPowerTarget(id, choices, index);
  });
  item.append(button, card);
  return item;
}

function positionCaptureGlimpseTip(square: HTMLElement) {
  const { left, right, top, bottom } = square.getBoundingClientRect();
  const clip = boardViewport.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  if (right <= Math.max(0, clip.left) || left >= Math.min(clientWidth, clip.right) || bottom <= 0 || top >= clientHeight) {
    captureGlimpseTip.hidePopover();
    return;
  }
  const { width, height } = captureGlimpseTip.getBoundingClientRect();
  const above = top - height;
  captureGlimpseTip.style.left = `${Math.max(8, Math.min((left + right - width) / 2, clientWidth - width - 8))}px`;
  captureGlimpseTip.style.top = `${above >= 8 ? above : Math.max(8, Math.min(bottom, clientHeight - height - 8))}px`;
}

function showCaptureGlimpseTip(square: HTMLButtonElement) {
  if (!captureGlimpseTip.matches(':popover-open')) captureGlimpseTip.showPopover();
  positionCaptureGlimpseTip(square);
}

function bindCaptureGlimpseTip(square: HTMLButtonElement) {
  square.setAttribute('aria-describedby', captureGlimpseTip.id);
  const show = () => showCaptureGlimpseTip(square);
  square.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') show(); });
  square.addEventListener('click', event => { if (event.pointerType === 'touch') show(); });
  square.addEventListener('pointerleave', event => {
    if (square.matches(':focus-visible') || (event.relatedTarget instanceof Node && captureGlimpseTip.contains(event.relatedTarget))) return;
    captureGlimpseTip.hidePopover();
  });
  square.addEventListener('blur', () => {
    if (!square.matches(':hover') && !captureGlimpseTip.matches(':hover')) captureGlimpseTip.hidePopover();
  });
}

function captureGlimpseSquare() {
  return boardElement.querySelector<HTMLButtonElement>('.capture-glimpse[aria-describedby]');
}

captureGlimpseTip.addEventListener('pointerleave', event => {
  const square = captureGlimpseSquare();
  if (square?.matches(':focus-visible') || (event.relatedTarget instanceof Node && square?.contains(event.relatedTarget))) return;
  captureGlimpseTip.hidePopover();
});
function syncCaptureGlimpseTip() {
  if (!captureGlimpseTip.matches(':popover-open')) return;
  const square = captureGlimpseSquare();
  if (square) positionCaptureGlimpseTip(square);
}
window.addEventListener('scroll', syncCaptureGlimpseTip, { capture: true, passive: true });
window.addEventListener('resize', syncCaptureGlimpseTip);

function renderPieceBadges(cell: HTMLButtonElement, badges: ReturnType<typeof pieceBadges>, r: number, c: number) {
  if (!badges.length) return;
  const stack = document.createElement('span');
  stack.className = 'piece-badges';
  stack.setAttribute('aria-hidden', 'true');
  for (const { mark, description } of badges) {
    stack.append(Object.assign(document.createElement('span'), { textContent: mark, title: description }));
  }
  const description = document.createElement('span');
  description.id = `board-effects-${r}-${c}`;
  description.className = 'sr-only';
  description.textContent = badges.map(badge => badge.description).join(' ');
  cell.setAttribute('aria-describedby', description.id);
  cell.append(stack, description);
}

function updateMoveFeedback() {
  if (landingNotice && remote && remote.moves.length > landingNotice.moveCount) landingNotice = null;
  const message = landingNotice?.message;
  // The status line may already carry the same notice; repeat it under the board only when it does not.
  setText(moveFeedback, message && (!remote || message !== roomStatus(remote)[1]) ? message : '');
}

function animateMove(from: Square, to: Square, impact?: Square, victim?: Piece | null): number {
  if (document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return 0;
  const source = boardSquare(...from);
  const target = boardSquare(...to);
  const piece = target?.querySelector<SVGElement>('.piece');
  if (!source || !target || !piece || typeof piece.animate !== 'function') return 0;
  const end = piece.getBoundingClientRect();
  if (!end.width || !end.height) return 0;
  const layer = moveLayer.getBoundingClientRect();
  const sourceRect = source.getBoundingClientRect();
  const targetRect = target.getBoundingClientRect();
  const dx = sourceRect.left - targetRect.left;
  const dy = sourceRect.top - targetRect.top;
  const duration = impact ? 155 : 220;
  const clone = piece.cloneNode(true) as SVGElement;
  clone.classList.add('board-moving-piece');
  Object.assign(clone.style, { left: `${end.left - layer.left}px`, top: `${end.top - layer.top}px`, width: `${end.width}px`, height: `${end.height}px` });
  moveLayer.append(clone);
  let motion: Animation;
  try {
    motion = clone.animate([
      { transform: `translate(${dx}px, ${dy}px)` },
      ...(impact ? [{ transform: 'translate(0, 0) scale(1.12, .9)', offset: .9 }] : []),
      { transform: 'translate(0, 0)' },
    ], { duration, easing: impact ? 'cubic-bezier(.55,.05,.65,1)' : 'cubic-bezier(.2,.75,.2,1)' });
  } catch (error) {
    clone.remove();
    console.warn('Could not animate the move', error);
    return 0;
  }
  const capturedSquare = impact && victim && boardSquare(...impact);
  let capturedPiece: HTMLElement | undefined;
  if (capturedSquare) {
    const rect = capturedSquare.getBoundingClientRect();
    capturedPiece = document.createElement('div');
    capturedPiece.className = 'board-captured-piece';
    capturedPiece.innerHTML = sprite(victim);
    Object.assign(capturedPiece.style, {
      left: `${rect.left - layer.left}px`, top: `${rect.top - layer.top}px`,
      width: `${rect.width}px`, height: `${rect.height}px`,
    });
    moveLayer.insertBefore(capturedPiece, clone);
  }
  piece.style.visibility = 'hidden';
  const cleanUp = () => {
    if (cancelLanding !== cleanUp) return;
    cancelLanding = null;
    motion.cancel();
    clone.remove();
    capturedPiece?.remove();
    piece.style.visibility = '';
  };
  cancelLanding = cleanUp;
  void motion.finished.then(cleanUp, cleanUp);
  return duration;
}

function createImpact(value: number, delay = 0) {
  const impact = document.createElement('div');
  impact.className = 'capture-impact';
  impact.dataset.value = String(value);
  impact.style.setProperty('--impact-delay', `${delay}ms`);
  const sparkCount = 3 + value;
  for (let index = 0; index < sparkCount; index++) {
    const angle = (index / sparkCount + .075) * 2 * Math.PI;
    const distance = (40 + value * 7) * (index % 2 ? .8 : 1);
    const spark = document.createElement('span');
    spark.style.setProperty('--spark-x', `${Math.cos(angle) * distance}%`);
    spark.style.setProperty('--spark-y', `${Math.sin(angle) * distance}%`);
    impact.append(spark);
  }
  impact.addEventListener('animationend', event => { if (event.target === impact) impact.remove(); });
  return impact;
}

function animateCapture({ square, value }: NonNullable<ReturnType<typeof matchFeedback>['impact']>, delay: number) {
  const target = boardSquare(...square);
  if (!target || document.hidden) return;
  const rect = target.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const layer = moveLayer.getBoundingClientRect();
  const impact = createImpact(value, delay);
  Object.assign(impact.style, {
    left: `${rect.left - layer.left}px`, top: `${rect.top - layer.top}px`,
    width: `${rect.width}px`, height: `${rect.height}px`,
  });
  moveLayer.querySelector('.capture-impact')?.remove();
  moveLayer.append(impact);
}

function selectPiece(r: number, c: number): boolean {
  if (!remote || !remote.joined || remote.side !== turn || phase !== 'playing' || gameOver || drag || sending) return false;
  if (selected?.[0] === r && selected[1] === c) return true;
  const piece = board[r][c];
  if (piece?.side !== turn) return false;
  const options = remote.options[`${r},${c}`] ?? [];
  if (!options.length) {
    moveNotice = 'This piece has no legal moves. Choose another piece.';
    render();
    return false;
  }
  selected = [r, c];
  possibleMoves = options;
  moveNotice = '';
  landingNotice = null;
  render();
  focusSquare(r, c);
  return true;
}

function invalidDrop() {
  moveNotice = 'Choose a highlighted square or another piece.';
  render();
}

function attemptMove(r: number, c: number) {
  if (!remote?.joined || remote.side !== turn || gameOver || phase !== 'playing' || drag || sending || !selected) return;
  if (!possibleMoves.some(([mr, mc]) => mr === r && mc === c)) {
    invalidDrop();
    return;
  }
  const move: MoveInput = { from: selected, to: [r, c] };
  // A fogged double advance can stop one square short. Let the server resolve that case first.
  if (completesPromotion(board, selected, move.to) && (!remote.fogOfWar || selected[1] !== c || Math.abs(selected[0] - r) === 1)) {
    choosePromotion(move);
  } else submitMove(move);
}

function choosePromotion(move: MoveInput) {
  if (!remote || promotionDialog.open) return;
  const side = remote.side;
  setText(element('#promotion-detail'), `Choose a piece for ${squareName(board.length, ...move.to)}.`);
  element('#promotion-choices').replaceChildren(...promotions.map(promotion => {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = sprite({ side, type: promotion });
    button.append(promotion[0].toUpperCase() + promotion.slice(1));
    button.addEventListener('click', () => {
      promotionDialog.close();
      submitMove({ ...move, promotion });
    });
    return button;
  }));
  promotionDialog.showModal();
}

function submitMove(move: MoveInput) {
  void sendAction({ type: 'move', ...move }, error => {
    if (error instanceof RequestError && error.status === 422 && !move.promotion) choosePromotion(move);
    else showError(error);
  });
}

function boardSquare(r: number, c: number): HTMLButtonElement | null {
  return boardElement.querySelector(`.square[data-row="${r}"][data-col="${c}"]`);
}

function focusSquare(r: number, c: number) {
  const cell = boardSquare(r, c);
  if (!cell) return;
  cell.focus({ preventScroll: true });
  revealBoardFocus(cell);
}

function eventSquare(target: EventTarget | null): Square | null {
  if (!(target instanceof Element)) return null;
  const cell = target.closest<HTMLButtonElement>('.square');
  if (!cell || cell.parentElement?.parentElement !== boardElement) return null;
  return [Number(cell.dataset.row), Number(cell.dataset.col)];
}

function squareAtPoint(x: number, y: number): Square | null {
  return eventSquare(document.elementFromPoint(x, y));
}

function setPrecision(enabled: boolean) {
  if (boardViewport.classList.contains('precision') !== enabled) {
    cancelDrag();
    cancelLanding?.();
  }
  boardViewport.classList.toggle('precision', enabled);
  precisionButton.setAttribute('aria-pressed', String(enabled));
  precisionHint.hidden = !enabled;
  if (!enabled) boardViewport.scrollLeft = 0;
}

function updatePrecision() {
  const width = boardViewport.clientWidth;
  const frameWidth = boardFrame.offsetWidth - boardElement.offsetWidth;
  boardTools.hidden = renderedSize <= INITIAL_BOARD_SIZE || width === 0 || width - frameWidth >= renderedSize * precisionSquareWidth;
  if (boardTools.hidden && precisionButton.getAttribute('aria-pressed') === 'true') setPrecision(false);
}

function revealBoardFocus(cell: HTMLElement) {
  if (!boardViewport.classList.contains('precision')) return;
  const viewport = boardViewport.getBoundingClientRect();
  const square = cell.getBoundingClientRect();
  const left = viewport.left + leftBoardRanks.offsetWidth;
  if (square.left < left) boardViewport.scrollLeft += square.left - left;
  else if (square.right > viewport.right) boardViewport.scrollLeft += square.right - viewport.right;
}

function highlightPowerArea(target: EventTarget | null = null) {
  if (phase !== 'target' || !isAreaPower(pendingPower)) return;
  const square = selectedPowerTarget === null && pendingPower !== 'radar' ? eventSquare(target) : null;
  const value = selectedPowerTarget ?? square?.join(',');
  const choice = value === undefined ? null : targetChoices.find(item => item.value === value);
  const area = choice ? previewPowerArea(pendingPower, board.length, choice, targetChoices) : null;
  const center = selectedPowerTarget !== null && pendingPower !== 'radar' ? choice?.square.join(',') : null;
  for (const button of boardElement.querySelectorAll<HTMLButtonElement>('.square')) {
    const key = eventSquare(button)?.join(',') ?? '';
    button.classList.toggle('power-preview', area?.has(key) ?? false);
    button.classList.toggle('power-preview-center', key === center);
    const selected = String(key === center);
    if (pendingPower !== 'radar' && button.getAttribute('aria-selected') !== selected) button.setAttribute('aria-selected', selected);
  }
}

function cancelDrag() {
  if (!drag) return;
  const current = drag;
  drag = null;
  isMoving = false;
  current.preview.remove();
  current.source.style.visibility = '';
  boardElement.classList.remove('dragging');
  boardElement.querySelector('.drop-target')?.classList.remove('drop-target');
  if (boardElement.hasPointerCapture(current.pointerId)) boardElement.releasePointerCapture(current.pointerId);
}

precisionButton.addEventListener('click', () => setPrecision(!boardViewport.classList.contains('precision')));
let viewportWidth = boardViewport.clientWidth;
new ResizeObserver(() => {
  if (viewportWidth === boardViewport.clientWidth) return;
  viewportWidth = boardViewport.clientWidth;
  cancelDrag();
  cancelLanding?.();
  const precisionWasFocused = document.activeElement === precisionButton;
  updatePrecision();
  if (precisionWasFocused && boardTools.hidden && boardFocus && !dialog.open && !powerDialog.open) focusSquare(...boardFocus);
  if (boardElement.contains(document.activeElement)) revealBoardFocus(document.activeElement as HTMLElement);
}).observe(boardViewport);
window.addEventListener('pagehide', () => {
  requestGeneration++;
  cancelDrag();
  cancelLanding?.();
  pendingLanding = null;
});
boardElement.addEventListener('pointerover', event => {
  if (event.pointerType !== 'touch') highlightPowerArea(event.target);
});
boardElement.addEventListener('focusout', event => highlightPowerArea(event.relatedTarget));
boardElement.addEventListener('pointerleave', () => highlightPowerArea(document.activeElement));
boardElement.addEventListener('focusin', event => {
  const square = eventSquare(event.target);
  if (!square) return;
  const cell = boardSquare(...square);
  if (!cell) return;
  if (boardFocus && !sameSquare(boardFocus, square)) boardSquare(...boardFocus)?.setAttribute('tabindex', '-1');
  boardFocus = square;
  cell.tabIndex = 0;
  revealBoardFocus(cell);
  if (cell.getAttribute('aria-describedby') === captureGlimpseTip.id) showCaptureGlimpseTip(cell);
  highlightPowerArea(cell);
});
function activateSquare(square: Square, keyboard = false) {
  if (sending || drag) return;
  if (phase === 'target') choosePowerTarget(...square);
  else if (phase === 'playing' && !gameOver) {
    const friendly = board[square[0]][square[1]]?.side === remote?.side;
    if (selected && (possibleMoves.some(move => sameSquare(move, square)) || (keyboard && !friendly))) attemptMove(...square);
    else if (friendly) selectPiece(...square);
  }
}
boardElement.addEventListener('click', event => {
  const square = eventSquare(event.target);
  if (!square) return;
  focusSquare(...square);
  activateSquare(square);
});
boardElement.addEventListener('pointerdown', event => {
  if (phase !== 'playing' || !event.isPrimary || event.button !== 0) return;
  const square = eventSquare(event.target);
  if (square && selected && possibleMoves.some(([r, c]) => r === square[0] && c === square[1])) return;
  if (!square || !selectPiece(...square)) return;
  const source = boardSquare(...square)?.querySelector<SVGElement>('.piece');
  if (!source) return;
  focusSquare(...square);
  event.preventDefault();
  const bounds = source.getBoundingClientRect();
  const preview = source.cloneNode(true) as SVGElement;
  preview.classList.add('moving-piece', 'dragging-piece');
  Object.assign(preview.style, { left: `${bounds.left}px`, top: `${bounds.top}px`, width: `${bounds.width}px`, height: `${bounds.height}px`, visibility: 'hidden' });
  document.body.appendChild(preview);
  drag = { pointerId: event.pointerId, startX: event.clientX, startY: event.clientY, source, preview, moved: false };
  isMoving = true;
  boardElement.setPointerCapture(event.pointerId);
});
boardElement.addEventListener('pointermove', event => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const dx = event.clientX - drag.startX, dy = event.clientY - drag.startY;
  if (!drag.moved && Math.hypot(dx, dy) < 4) return;
  event.preventDefault();
  drag.moved = true;
  drag.source.style.visibility = 'hidden';
  drag.preview.style.visibility = '';
  drag.preview.style.transform = `translate(${dx}px, ${dy}px)`;
  boardElement.classList.add('dragging');
  boardElement.querySelector('.drop-target')?.classList.remove('drop-target');
  const target = squareAtPoint(event.clientX, event.clientY);
  if (target && possibleMoves.some(([r, c]) => r === target[0] && c === target[1])) {
    boardSquare(...target)?.classList.add('drop-target');
  }
});
boardElement.addEventListener('pointerup', event => {
  if (!drag || drag.pointerId !== event.pointerId) return;
  const moved = drag.moved;
  const target = squareAtPoint(event.clientX, event.clientY);
  cancelDrag();
  if (!moved) return;
  if (target) {
    focusSquare(...target);
    attemptMove(...target);
  }
  else invalidDrop();
});
for (const name of ['pointercancel', 'lostpointercapture'] as const) {
  boardElement.addEventListener(name, event => {
    if (!drag || drag.pointerId !== event.pointerId) return;
    cancelDrag();
    moveNotice = 'Drag cancelled. Choose a destination or another piece.';
    render();
  });
}
const boardDirections: Record<string, Square> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
boardElement.addEventListener('keydown', event => {
  if (!remote || drag || event.altKey || event.ctrlKey || event.metaKey) return;
  const square = eventSquare(event.target);
  if (!square) return;
  const direction = boardDirections[event.key];
  if (direction) {
    event.preventDefault();
    focusSquare(...stepBoardFocus(square, direction, board.length, remote.side));
  } else if (event.key === ' ' || event.key === 'Enter') {
    event.preventDefault();
    if (!event.repeat) activateSquare(square, true);
  }
});
element<HTMLButtonElement>('#help-button').addEventListener('click', () => dialog.showModal());
element<HTMLButtonElement>('#feedback-button').addEventListener('click', () => {
  feedbackDialog.showModal();
  feedbackMessage.focus();
});
feedbackForm.addEventListener('submit', event => {
  event.preventDefault();
  const message = feedbackMessage.value.trim();
  if (!message) {
    feedbackStatus.textContent = 'Please enter your feedback.';
    feedbackMessage.focus();
    return;
  }
  feedbackSubmit.disabled = true;
  feedbackStatus.textContent = 'Sending feedback…';
  void (async () => {
    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message }),
      });
      if (!response.ok) {
        feedbackStatus.textContent = response.status === 429
          ? 'Too many submissions. Please wait a few minutes and try again.'
          : 'Couldn’t send feedback. Please try again.';
        return;
      }
      if (feedbackMessage.value.trim() === message) feedbackMessage.value = '';
      feedbackStatus.textContent = 'Thank you for your feedback.';
    } catch {
      feedbackStatus.textContent = 'Couldn’t send feedback. Check your connection and try again.';
    } finally {
      feedbackSubmit.disabled = false;
    }
  })();
});
setupPanel.addEventListener('submit', event => {
  event.preventDefault();
  if (powerStage?.kind !== 'setup') return;
  const choice = intervalOptions.find(option => option.checked);
  const fog = fogOptions.find(option => option.checked);
  const initiativeChoice = initiativeOptions.find(option => option.checked);
  const variant = variantOptions.find(option => option.checked)?.value === 'chess960' ? 'chess960' : 'standard';
  if (choice && fog && initiativeChoice) void submitPowerAction({ type: 'setup', interval: Number(choice.value), fogOfWar: fog.value === 'on', initiativeEnabled: initiativeChoice.value === 'on', variant });
});
banConfirm.addEventListener('click', () => {
  if (powerStage?.kind !== 'ban' || powerStage.mode !== 'dialog' || !powerStage.ban) return;
  void submitPowerAction({ type: 'ban', id: powerStage.ban });
});
powerActivate.addEventListener('click', () => {
  if (powerStage?.mode !== 'target' || !isAreaPower(pendingPower) || selectedPowerTarget === null) return;
  void submitPowerAction({ type: 'power', id: pendingPower, target: selectedPowerTarget });
});
powerConfirmPlay.addEventListener('click', () => {
  if (powerStage?.mode !== 'target' || !pendingPower || !isUntargetedPower(pendingPower)) return;
  void submitPowerAction({ type: 'power', id: pendingPower });
});
powerConfirmBack.addEventListener('click', returnToHand);
powerConfirmDialog.addEventListener('cancel', event => {
  event.preventDefault();
  returnToHand();
});
// A close the stage didn't ask for, such as a repeated Escape, still returns the card to the hand.
powerConfirmDialog.addEventListener('close', () => {
  if (powerStage?.mode === 'target' && !powerStage.pending && pendingPower && isUntargetedPower(pendingPower)) returnToHand();
});
element<HTMLButtonElement>('#power-back').addEventListener('click', returnToHand);
powerReview.addEventListener('click', reviewBoard);
powerResumeButton.addEventListener('click', () => {
  if (powerStage?.mode === 'review') openPowerChoice();
});
powerDialog.addEventListener('cancel', event => {
  event.preventDefault();
  reviewBoard();
});
dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
feedbackDialog.addEventListener('click', event => { if (event.target === feedbackDialog) feedbackDialog.close(); });

type RoomOperation = 'create' | 'join' | 'view' | 'action';
class RequestError extends Error {
  constructor(readonly operation: RoomOperation, readonly status: number, readonly detail?: string) {
    super('Room request failed.');
  }
}

async function request<T = unknown>(path: string, method = 'GET', data?: unknown): Promise<T> {
  const operation = path === '/api/rooms' ? 'create' : path.endsWith('/join') ? 'join' : path.endsWith('/action') ? 'action' : 'view';
  try {
    const response = await fetch(path, {
      method,
      headers: {
        ...(secret && (operation === 'view' || operation === 'action') ? { Authorization: `Bearer ${secret}` } : {}),
        ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: data !== undefined ? JSON.stringify(data) : undefined,
      cache: 'no-store',
    });
    if (!response.ok) {
      const detail = operation === 'action' && (response.status === 400 || response.status === 409)
        ? await response.json().then(body => typeof body?.error === 'string' ? body.error : undefined, () => undefined)
        : undefined;
      throw new RequestError(operation, response.status, detail);
    }
    return await response.json();
  } catch (error) {
    throw error instanceof RequestError ? error : new RequestError(operation, 0);
  }
}

type RoomIssue = { message: string; retry?: 'create' | 'join' | 'view' };
let roomIssue: (RoomIssue & { operation: RoomOperation }) | null = null;

function getRoomIssue(operation: RoomOperation, status: number, detail?: string): RoomIssue {
  if (status === 429) return {
    message: 'Too many attempts in a short time. Wait a few minutes, then try again.',
    retry: operation === 'action' ? 'view' : operation,
  };
  if (operation === 'create') return { message: 'Couldn’t create a game. Check your connection and try again.', retry: 'create' };
  if (status === 404) return { message: 'This game has expired or no longer exists. Ask for a new invite or create a game from the lobby.' };
  if (operation === 'join' && status === 403) return { message: 'This game is a direct Discord challenge. Open the challenge from Discord and sign in with the account it was sent to.' };
  if (status === 401 || status === 403) return { message: 'This browser can’t access your seat. Reopen the invite in the browser you used to join, or start a new game.' };
  if (operation === 'join' && status === 409) return { message: 'Both seats in this game are filled. Ask for a new invite, or reopen this link in the browser you joined from.' };
  if ((operation === 'join' || operation === 'view') && status === 400) return { message: 'This invite link isn’t valid. Check the full link or ask your friend to resend it.' };
  if (detail === 'Move blocked. Choose another move.') return {
    message: 'Fog blocked that move. Choose another highlighted destination or another piece.',
    retry: 'view',
  };
  if (operation === 'action') return {
    message: status === 400 || status === 409
      ? 'That move or choice isn’t available. Refresh the board and choose again.'
      : 'Couldn’t confirm that move or choice. Refresh the board before trying it again.',
    retry: 'view',
  };
  return {
    message: operation === 'join'
      ? 'Couldn’t join the game. Check your connection and try again.'
      : 'Couldn’t reach the game. Check your connection and try again.',
    retry: operation,
  };
}

function clearRoomIssue() {
  roomIssue = null;
  recoveryPanel.hidden = true;
}

function showError(error: unknown) {
  if (!(error instanceof RequestError)) console.error('Could not update the game.', error);
  const failure = error instanceof RequestError ? error : new RequestError('view', 0);
  const { operation, status, detail } = failure;
  roomIssue = { operation, ...getRoomIssue(operation, status, detail) };
  if (!roomIssue.retry) {
    requestGeneration++;
    stopPolling();
    clearInteraction();
    if (drawDialog.open) drawDialog.close();
    if (concedeDialog.open) concedeDialog.close();
    game.hidden = true;
    pregame.hidden = true;
  }
  setText(connectionStatus, '');
  if (powerDialog.open) element('#power-error').after(recoveryPanel);
  else notices.append(recoveryPanel);
  recoveryPanel.hidden = false;
  setText(element('#recovery-message'), roomIssue.message);
  retryButton.hidden = !roomIssue.retry;
  setText(retryButton, operation === 'action' ? 'Refresh board' : 'Try again');
  element<HTMLAnchorElement>('#recovery-lobby').hidden = operation === 'create' || !!remote && !!roomIssue.retry;
}

powerDialog.addEventListener('close', () => {
  if (!powerDialog.open && recoveryPanel.parentElement !== notices) notices.append(recoveryPanel);
});

async function sendAction(action: Exclude<RoomAction, { type: 'react' }>, onError = showError) {
  if (sending || !roomId) return;
  sending = true;
  const generation = ++requestGeneration;
  const id = roomId, token = secret;
  const before = remote && { size: board.length, side: remote.side, moveCount: remote.moves.length };
  const current = () => generation === requestGeneration && roomId === id && secret === token;
  try {
    const result = await request<ActionResult>(`/api/rooms/${id}/action`, 'POST', action);
    if (!current()) return;
    if (action.type === 'move') {
      clearInteraction();
      if (before && result.move && sameSquare(result.move.from, action.from)) {
        pendingLanding = { move: result.move, before };
        if (result.move.notice) landingNotice = { message: result.move.notice, moveCount: before.moveCount + 1 };
      }
    }
    await refresh(true);
    if (current()) updateMoveFeedback();
  } catch (error) {
    if (current()) onError(error);
  } finally {
    pendingLanding = null;
    sending = false;
  }
}

function setReactionsAvailable(available: boolean) {
  for (const button of reactionButtons.children) {
    if (available) button.removeAttribute('aria-disabled');
    else button.setAttribute('aria-disabled', 'true');
  }
}

function renderReaction(status: HTMLElement, player: string, emoji: ReactionEmoji) {
  const splash = document.createElement('div');
  splash.className = 'reaction-splash';
  const sticker = document.createElement('div');
  sticker.className = 'reaction-sticker';
  sticker.setAttribute('aria-hidden', 'true');
  sticker.append(reactionIcon(emoji), player);
  const impact = createImpact(5);
  impact.setAttribute('aria-hidden', 'true');
  const label = document.createElement('span');
  label.className = 'sr-only';
  label.textContent = `${player}: ${REACTIONS[emoji]}`;
  splash.append(impact, sticker, label);
  splash.addEventListener('animationend', event => { if (event.target === splash) splash.remove(); });
  status.replaceChildren(splash);
}

async function sendReaction(emoji: ReactionEmoji) {
  if (!roomId || matchToolbar.hidden) return;
  setReactionsAvailable(false);
  setText(reactionFeedback, 'Sending reaction…');
  try {
    await request<ActionResult>(`/api/rooms/${roomId}/action`, 'POST', { type: 'react', emoji });
    setText(reactionFeedback, '');
    if (!matchToolbar.hidden) renderReaction(ownReactionStatus, 'You', emoji);
  } catch (error) {
    if (error instanceof RequestError && error.status === 429) {
      setText(reactionFeedback, 'Wait before reacting again.');
    } else {
      setText(reactionFeedback, 'Couldn’t send reaction. Try again.');
      setReactionsAvailable(true);
      return;
    }
  }
  window.setTimeout(() => {
    setReactionsAvailable(true);
    setText(reactionFeedback, '');
  }, REACTION_COOLDOWN_MS);
}

let lastOpponentReaction = 0;
function showOpponentReaction(reaction: Reaction | null) {
  if (!reaction || reaction.sentAt <= lastOpponentReaction) return;
  lastOpponentReaction = reaction.sentAt;
  renderReaction(opponentReactionStatus, 'Opponent', reaction.emoji);
}

function positionPowerLogCard(card: HTMLElement, trigger: HTMLElement) {
  const anchor = trigger.getBoundingClientRect();
  const { width, height } = card.getBoundingClientRect();
  const { clientWidth, clientHeight } = document.documentElement;
  const above = anchor.top - height;
  card.style.left = `${Math.max(8, Math.min(anchor.left, clientWidth - width - 8))}px`;
  card.style.top = `${Math.max(8, Math.min(above >= 8 ? above : anchor.bottom, clientHeight - height - 8))}px`;
}

/** Shows a card's face beside its trigger on hover, focus or tap. The card must follow its trigger in the DOM. */
function bindCardPopover(entry: HTMLElement, trigger: HTMLElement, card: HTMLElement) {
  const show = () => {
    if (!card.matches(':popover-open')) card.showPopover();
    positionPowerLogCard(card, trigger);
  };
  entry.addEventListener('pointerenter', event => { if (event.pointerType !== 'touch') show(); });
  entry.addEventListener('pointerleave', () => { if (document.activeElement !== trigger) card.hidePopover(); });
  trigger.addEventListener('focus', show);
  trigger.addEventListener('blur', () => { if (!entry.matches(':hover')) card.hidePopover(); });
  return { show };
}

function renderPowerLogEntry(power: PowerId, index: number) {
  const entry = document.createElement('div');
  entry.className = 'power-log-entry';
  const details = powerDetails(power);
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.textContent = `Played ${details.name}`;
  const card = document.createElement('div');
  card.className = 'power-log-card';
  card.popover = 'auto';
  card.setAttribute('role', 'tooltip');
  // The face-up card carries the effect; the log line names only the card to keep the log compact.
  const { description } = renderPowerCard(card, power, details);
  description.id = `power-log-effect-${index}`;
  trigger.setAttribute('aria-describedby', description.id);
  entry.append(trigger, card);
  const { show } = bindCardPopover(entry, trigger, card);
  trigger.addEventListener('click', show);
  return entry;
}

/** A pick stays face down in the log for both players; the card is only named once it is played. */
function renderPickLogEntry() {
  const entry = document.createElement('div');
  entry.className = 'power-log-entry power-log-pick';
  entry.append(cardBack(), 'Picked a perk');
  return entry;
}

function renderMoveLog({ moves, powerLog }: PlayerView, previousMoveCount: number, previousPowerCount: number) {
  const entries = element<HTMLTableSectionElement>('#move-log-entries');
  const newRows = document.createDocumentFragment();
  let row: HTMLTableRowElement | undefined = entries.rows[0];
  function turnCell(side: Side, moveNumber: number) {
    const label = String(moveNumber);
    if (row?.cells[0].textContent !== label) {
      row = document.createElement('tr');
      const number = document.createElement('th');
      number.scope = 'row';
      number.textContent = label;
      row.append(number);
      row.insertCell();
      row.insertCell();
      newRows.prepend(row);
    }
    return row.cells[side === 'white' ? 1 : 2];
  }

  let powerIndex = previousPowerCount;
  for (let ply = previousMoveCount; ply <= moves.length; ply++) {
    const moveNumber = Math.floor(ply / 2) + 1;
    while (powerIndex < powerLog.length && powerLog[powerIndex].afterMove === ply) {
      const entry = powerLog[powerIndex];
      turnCell(entry.side, moveNumber).append(entry.type === 'play' ? renderPowerLogEntry(entry.power, powerIndex) : renderPickLogEntry());
      powerIndex++;
    }
    if (ply === moves.length) break;
    const { side, from, to, requested, piece, promotion, castled, capturedType } = moves[ply];
    const description = document.createElement('div');
    const pieceLabel = piece ? `${piece[0].toUpperCase()}${piece.slice(1)} · ` : '';
    if (castled) description.textContent = `${pieceLabel}Castled · ${to}`;
    else if (requested) description.textContent = `${pieceLabel}${from ?? 'Hidden'} → ${requested} · Blocked at ${to ?? 'Hidden'}${promotion ? ` · ${promotion}` : ''}`;
    else if (from || to) description.textContent = `${pieceLabel}${from ?? 'Hidden'} → ${to ?? 'Hidden'}${promotion ? ` · ${promotion}` : ''}`;
    else {
      description.className = 'hidden-move';
      description.textContent = 'Hidden by fog';
    }
    if (capturedType) description.append(` · Captured ${capturedType}`);
    turnCell(side, moveNumber).append(description);
  }
  entries.prepend(newRows);
  const hasEntries = moves.length + powerLog.length > 0;
  element<HTMLElement>('#move-log-empty').hidden = hasEntries;
  element<HTMLTableElement>('#move-log-table').hidden = !hasEntries;
}

function renderRematch(view: PlayerView) {
  const { rematch } = view;
  const focused = document.activeElement;
  rematchPanel.hidden = !rematch;
  const incoming = rematch?.status === 'offered' && rematch.by !== view.side;
  offerRematch.hidden = rematch?.status !== 'available';
  acceptRematch.hidden = declineRematch.hidden = !incoming;
  setText(rematchStatus, incoming ? 'Your opponent requested a rematch.'
    : rematch?.status === 'offered' ? 'Rematch requested. Waiting for your opponent.'
    : rematch?.status === 'declined' ? (rematch.by === view.side ? 'Your opponent declined the rematch.' : 'You declined the rematch.')
    : rematch?.status === 'available' ? 'Play again with the same settings.'
    : '');
  if (!rematchPanel.hidden && [offerRematch, acceptRematch, declineRematch].some(button => button === focused && button.hidden)) {
    rematchStatus.focus();
  }
}

let refreshSequence = 0, appliedRefresh = 0;

async function refresh(force = false) {
  if (!roomId || !secret || isMoving || (sending && !force)) return;
  const generation = requestGeneration;
  const sequence = ++refreshSequence;
  try {
    const { opponentReaction, ...next } = await request<RoomView>(`/api/rooms/${roomId}`);
    const previousMoveCount = remote?.moves.length ?? 0;
    const previousPowerCount = remote?.powerLog.length ?? 0;
    if (generation !== requestGeneration || sequence < appliedRefresh || next.moves.length < previousMoveCount || next.powerLog.length < previousPowerCount) return;
    if (next.rematch?.status === 'accepted') {
      localStorage.setItem(seatKey(next.rematch.id), secret);
      const url = new URL(location.pathname, location.href);
      url.searchParams.set('game', next.rematch.id);
      location.replace(url.href);
      requestGeneration++;
      stopPolling();
      return;
    }
    appliedRefresh = sequence;
    if (remote?.rematch?.status !== next.rematch?.status) setText(rematchError, '');
    const changed = !remote || JSON.stringify(next) !== JSON.stringify(remote);
    const feedback = matchFeedback(remote, next);
    const square = feedback.impact?.square;
    const victim = square && remote?.board[square[0]]?.[square[1]];
    if (next.moves.length !== previousMoveCount || next.powerLog.length !== previousPowerCount) {
      renderMoveLog(next, previousMoveCount, previousPowerCount);
    }
    remote = next;
    if (!needsPolling(next)) stopPolling();
    setText(connectionStatus, '');
    if (roomIssue?.operation === 'view' || roomIssue?.operation === 'join' || (force && roomIssue?.operation === 'action')) clearRoomIssue();
    const wasPregame = !pregame.hidden;
    const isPregame = !next.joined || next.phase === 'setup' || next.phase === 'ban';
    pregame.hidden = !isPregame;
    game.hidden = isPregame;
    if (!isPregame && next.phase !== 'over') showOpponentReaction(opponentReaction);
    if (!changed) return;
    renderRematch(next);
    board = next.board;
    turn = next.turn;
    gameOver = next.phase === 'over';
    moveNotice = next.notice;
    lastMove = next.lastMove;
    banned = next.banned;
    draft = next.draft;
    offered = next.offered;
    interval = next.interval;
    const previousPowerStage = powerStage;
    const resumeFocused = document.activeElement === powerResumeButton;
    const enteringPowerStage = syncPowerPhase(next);
    if (gameOver || next.turn !== next.side || next.moves.length !== previousMoveCount) {
      if (promotionDialog.open) promotionDialog.close();
    }
    if (isPregame) {
      if (enteringPowerStage && powerStage?.kind === 'setup') {
        for (const option of intervalOptions) option.checked = Number(option.value) === next.interval;
        for (const option of fogOptions) option.checked = (option.value === 'on') === next.fogOfWar;
        for (const option of initiativeOptions) option.checked = (option.value === 'on') === next.initiativeEnabled;
      }
      renderPregame(next);
      if (enteringPowerStage && powerStage?.kind === 'ban') openPowerChoice();
      else if ((!wasPregame || previousPowerStage && !powerStage) && document.activeElement === document.body) pregameTitle.focus();
      return;
    }
    renderInitiative(next);
    render();
    const landing = pendingLanding;
    pendingLanding = null;
    const duration = landing && !dialog.open && !powerDialog.open && canAnimateLanding(landing.move, landing.before, next)
      ? animateMove(landing.move.from, landing.move.to, square, victim?.side !== next.side ? victim : null) : 0;
    if (feedback.impact) animateCapture(feedback.impact, duration);
    if (feedback.move) gameSound.play(feedback.move, (feedback.move === 'capture' ? duration : 0) / 1000);
    if (feedback.outcome) gameSound.play(feedback.outcome, feedback.move ? (duration + 170) / 1000 : 0);
    if (enteringPowerStage && powerStage?.kind !== 'play') openPowerChoice();
    else if (phase === 'target') highlightPowerArea(document.activeElement);
    else if (previousPowerStage?.kind === 'choice' && powerStage?.kind === 'play' && (previousPowerStage.mode !== 'review' || resumeFocused) && !gameOver && !dialog.open) {
      // The new card joins the end of the hand, ready to play now or later.
      handCards.querySelector<HTMLButtonElement>('li:last-child .hand-card')?.focus();
    } else if (previousPowerStage?.kind === 'play' && previousPowerStage.mode === 'target' && powerStage?.kind === 'play' && !gameOver && !dialog.open) {
      const firstMove = Object.keys(next.options)[0];
      const [r, c] = firstMove ? firstMove.split(',').map(Number)
        : next.side === 'white' ? [board.length - 1, 0] : [0, board.length - 1];
      focusSquare(r, c);
    } else if (wasPregame && document.activeElement === document.body) statusHeading.focus();
    if (next.phase === 'over' && concedeDialog.open) concedeDialog.close();
    const mustRespond = next.phase !== 'over' && next.drawOffer != null && next.drawOffer !== next.side;
    if (mustRespond && !drawDialog.open) {
      setText(element('#draw-error'), '');
      drawDialog.showModal();
    } else if (!mustRespond && drawDialog.open) {
      drawDialog.close();
    }
  } catch (error) {
    if (generation === requestGeneration && sequence >= appliedRefresh) showError(error);
  }
}

function needsPolling(view: PlayerView) {
  return view.phase !== 'over' || view.rematch?.status === 'available' || view.rematch?.status === 'offered';
}

function stopPolling() {
  clearInterval(polling);
  polling = undefined;
}

async function start() {
  if (starting) return;
  if (roomId === null) {
    lobby.hidden = onProfilePage || challengeId !== null;
    game.hidden = true;
    if (!onProfilePage && challengeId === null) renderShowcase(lobby);
    return;
  }
  starting = true;
  lobby.hidden = true;
  try {
    if (!/^[A-Za-z0-9_-]{1,64}$/.test(roomId)) throw new RequestError('join', 400);
    if (!secret) {
      setText(connectionStatus, 'Joining the game…');
      const joined = await request<Awaited<ReturnType<GameStore['join']>>>(`/api/rooms/${roomId}/join`, 'POST');
      secret = joined.token;
      localStorage.setItem(seatKey(roomId), secret);
    }
    const invite = new URL(location.pathname, location.href);
    invite.searchParams.set('game', roomId);
    inviteLink.value = invite.href;
    reconnectLink.value = invite.href;
    setText(connectionStatus, 'Opening the game…');
    await refresh();
    if (remote && needsPolling(remote) && (!game.hidden || !pregame.hidden) && polling === undefined) polling = window.setInterval(() => { void refresh(); }, 1500);
  } catch (error) {
    showError(error);
  } finally {
    starting = false;
  }
}

async function createGame() {
  if (createButton.disabled) return;
  createButton.disabled = true;
  setText(createButton, 'Creating game…');
  clearRoomIssue();
  try {
    const created = await request<Awaited<ReturnType<GameStore['create']>>>('/api/rooms', 'POST');
    roomId = created.id;
    secret = created.token;
    localStorage.setItem(seatKey(roomId), secret);
    const url = new URL(location.href);
    url.searchParams.set('game', roomId);
    history.replaceState(null, '', url);
    await start();
  } catch (error) {
    showError(error);
  } finally {
    createButton.disabled = false;
    setText(createButton, 'Create a game');
  }
}

createButton.addEventListener('click', () => { void createGame(); });
retryButton.addEventListener('click', async () => {
  const retry = roomIssue?.retry;
  if (!retry || retryButton.disabled || sending) return;
  retryButton.disabled = true;
  try {
    if (retry === 'create') await createGame();
    else if (!remote || retry === 'join') await start();
    else await refresh(true);
    if (recoveryPanel.hidden && !game.hidden && !powerDialog.open && document.activeElement === document.body) statusHeading.focus({ preventScroll: true });
  } finally {
    retryButton.disabled = false;
  }
});
async function copyInvite(link: HTMLInputElement, feedback: HTMLElement) {
  try {
    await navigator.clipboard.writeText(link.value);
    setText(feedback, 'Link copied.');
  } catch {
    link.select();
    setText(feedback, 'The link is selected. Copy it from the field.');
  }
}
element('#copy-invite').addEventListener('click', () => void copyInvite(inviteLink, inviteFeedback));
element('#copy-reconnect').addEventListener('click', () => void copyInvite(reconnectLink, element('#reconnect-feedback')));
function syncPowerLogCard(event: Event) {
  const card = document.querySelector<HTMLElement>('.power-log-card:popover-open');
  const trigger = card?.previousElementSibling;
  if (!card || !(trigger instanceof HTMLElement) || event.target === card) return;
  const anchor = trigger.getBoundingClientRect();
  if (anchor.bottom <= 0 || anchor.top >= document.documentElement.clientHeight) {
    card.hidePopover();
  } else {
    positionPowerLogCard(card, trigger);
  }
}
window.addEventListener('scroll', syncPowerLogCard, { capture: true, passive: true });
window.addEventListener('resize', syncPowerLogCard);
for (const emoji of Object.keys(REACTIONS)) {
  if (!isReactionEmoji(emoji)) continue;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'text-button';
  button.setAttribute('aria-label', `Send ${REACTIONS[emoji].toLowerCase()} reaction`);
  button.title = REACTIONS[emoji];
  button.append(reactionIcon(emoji));
  button.addEventListener('click', () => {
    if (!button.hasAttribute('aria-disabled')) void sendReaction(emoji);
  });
  reactionButtons.append(button);
}
offerDrawButton.addEventListener('click', () => void sendAction({ type: 'offer-draw' }));
for (const [button, action] of [
  [offerRematch, { type: 'offer-rematch' }],
  [acceptRematch, { type: 'respond-rematch', accept: true }],
  [declineRematch, { type: 'respond-rematch', accept: false }],
] as const) {
  button.addEventListener('click', async () => {
    if (sending) return;
    setText(rematchError, '');
    const buttons = [offerRematch, acceptRematch, declineRematch];
    for (const control of buttons) control.setAttribute('aria-disabled', 'true');
    try {
      await sendAction(action, error => {
        if (error instanceof RequestError && (error.status === 401 || error.status === 404)) showError(error);
        else setText(rematchError, error instanceof RequestError && error.detail
          ? error.detail : 'Couldn’t confirm your rematch choice. Try again.');
      });
    } finally {
      for (const control of buttons) control.removeAttribute('aria-disabled');
    }
  });
}
const matchTipAnchors = [offerControl, perkCountdown, initiativeMeter];
for (const anchor of matchTipAnchors) {
  anchor.addEventListener('pointerdown', () => {
    if (anchor.tabIndex !== 0) return;
    anchor.classList.remove('dismissed');
    anchor.focus();
  });
  anchor.addEventListener('pointerenter', () => anchor.classList.remove('dismissed'));
  anchor.addEventListener('focus', () => anchor.classList.remove('dismissed'));
}
document.addEventListener('keydown', event => {
  if (event.key !== 'Escape') return;
  for (const anchor of matchTipAnchors) {
    if (anchor.matches(':hover, :focus') || (anchor === initiativeMeter && initiative.matches(':hover'))) {
      anchor.classList.add('dismissed');
    }
  }
});
initiative.addEventListener('pointerenter', () => initiativeMeter.classList.remove('dismissed'));
drawDialog.addEventListener('cancel', event => event.preventDefault());
for (const accept of [false, true]) {
  element(accept ? '#accept-draw' : '#decline-draw').addEventListener('click', () => {
    setText(element('#draw-error'), '');
    void sendAction({ type: 'respond-draw', accept }, () => {
      setText(element('#draw-error'), 'Could not confirm your response. Try again.');
    });
  });
}
element('#concede').addEventListener('click', () => {
  setText(element('#concede-error'), '');
  concedeDialog.showModal();
});
element('#confirm-concede').addEventListener('click', () => {
  setText(element('#concede-error'), '');
  void sendAction({ type: 'concede' }, () => {
    setText(element('#concede-error'), 'Could not confirm the concession. Try again.');
  });
});
clearInteraction();
const profile = onProfilePage ? initProfile({ onExpired: () => void account.refresh() }) : null;
function openChallengeGame(seat: { id: string; token: string | null }) {
  element<HTMLElement>('#challenge').hidden = true;
  roomId = seat.id;
  secret = seat.token;
  const url = new URL(location.href);
  url.searchParams.delete('challenge');
  url.searchParams.set('game', seat.id);
  history.replaceState(null, '', url);
  void start();
}
const challenge = challengeId === null ? null : initChallenge({ id: challengeId, onSeat: openChallengeGame, onSignedOut: () => void account.refresh() });
const account = initAccount({
  currentGame: () => roomId,
  currentChallenge: () => roomId === null ? challengeId : null,
  onProfilePage,
  onSession: session => {
    profile?.update(session);
    if (roomId === null) challenge?.update(session);
  },
});
void start();
