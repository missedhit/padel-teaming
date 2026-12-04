// Account screen: sign in, groups, members.
import { esc, plural } from './util.js';

function notice(ui) {
  return ui.message ? `<p class="notice ${ui.error ? 'bad' : ''}" role="status">${esc(ui.message)}</p>` : '';
}

function signedOut(ui) {
  const signup = ui.mode === 'signup';
  return `
  <section class="card">
    <div class="seg" role="group" aria-label="Sign in or create an account">
      <button data-action="acct-mode" data-mode="login" aria-pressed="${!signup}" class="${signup ? '' : 'on'}">Sign in</button>
      <button data-action="acct-mode" data-mode="signup" aria-pressed="${signup}" class="${signup ? 'on' : ''}">Create account</button>
    </div>
    <form class="stack" data-submit="${signup ? 'acct-signup' : 'acct-login'}" novalidate>
      ${signup ? `<label class="field">Your name
        <input type="text" name="name" maxlength="40" autocomplete="name" autocapitalize="words" enterkeyhint="next">
      </label>` : ''}
      <label class="field">Email
        <input type="email" name="email" maxlength="254" autocomplete="${signup ? 'email' : 'username'}" autocapitalize="none" spellcheck="false" inputmode="email" enterkeyhint="next">
      </label>
      <label class="field">Password${signup ? ' (at least 8 characters)' : ''}
        <input type="password" name="password" maxlength="200" autocomplete="${signup ? 'new-password' : 'current-password'}" enterkeyhint="go">
      </label>
      ${notice(ui)}
      <button type="submit" class="primary wide"${ui.busy ? ' disabled' : ''}>${ui.busy ? 'One moment...' : signup ? 'Create account' : 'Sign in'}</button>
    </form>
    <p class="hint">${signup
      ? 'No email is ever sent, so there is no "forgot password" link. If you lose your password, the owner of your group can give you a new one.'
      : 'Forgot your password? Ask the owner of your group to reset it for you.'}</p>
  </section>
  <section class="card">
    <h3>Why sign in?</h3>
    <ul>
      <li>Everyone in your group sees the same saved players and history.</li>
      <li>A live session updates on every phone as scores go in.</li>
      <li>Anyone with the watch link can follow along without an account.</li>
    </ul>
    <p class="hint">Without an account the app keeps working as before, on this phone only.</p>
  </section>`;
}

function groupCard(acct, ui) {
  const g = acct.group;
  const d = ui.detail && ui.detail.group.id === g.id ? ui.detail : null;
  if (!d) return `<section class="card"><h3>${esc(g.name)}</h3><p class="hint">${ui.offline ? 'No connection. Showing what this phone has saved.' : 'Loading...'}</p></section>`;
  const owner = d.group.role === 'owner';
  const roster = [...d.roster].sort((a, b) => a.name.localeCompare(b.name));
  const playerName = (id) => roster.find((r) => r.id === id)?.name;
  const mine = roster.find((r) => r.userId === acct.user.id) || null;
  const myKey = acct.user.name.trim().replace(/\s+/g, ' ').toLowerCase();
  const pickable = roster.filter((r) => !r.userId || r.userId === acct.user.id);
  const meChips = pickable.map((r) => `<button class="chip${r === mine ? ' on' : !mine && r.key === myKey ? ' suggest' : ''}" data-action="link-me" data-pid="${esc(r.id)}" aria-pressed="${r === mine}">${esc(r.name)}</button>`).join('');
  const playsAs = (m) => {
    if (owner) {
      const options = [`<option value="">Not linked</option>`, ...roster.map((r) => `<option value="${esc(r.id)}"${r.id === m.playerId ? ' selected' : ''}>${esc(r.name)}${r.userId && r.userId !== m.id ? ' (linked)' : ''}</option>`)].join('');
      return `<label class="playsas">Plays as <select data-link-user="${esc(m.id)}" aria-label="Player for ${esc(m.name)}">${options}</select></label>`;
    }
    return m.playerId ? `<br><small class="mail">plays as ${esc(playerName(m.playerId) || '?')}</small>` : '';
  };
  const members = d.members.map((m) => `<div class="arow${owner ? ' member' : ''}">
      <span>${esc(m.name)}${m.you ? ' <small>you</small>' : ''}${m.role === 'owner' ? ' <small>owner</small>' : ''}${m.email ? `<br><small class="mail">${esc(m.email)}</small>` : ''}${owner ? '' : playsAs(m)}</span>
      ${owner ? playsAs(m) : ''}
      ${owner && !m.you ? `<span class="btns">
        <button class="ghost small" data-action="member-reset" data-uid="${esc(m.id)}" data-name="${esc(m.name)}">New password</button>
        <button class="ghost small danger" data-action="member-remove" data-uid="${esc(m.id)}" data-name="${esc(m.name)}">Remove</button>
      </span>` : ''}
    </div>`).join('');
  return `
  <section class="card">
    <h3>${esc(d.group.name)}</h3>
    <p class="hint">${plural(d.members.length, 'member', 'members')}, ${plural(d.roster.length, 'saved player', 'saved players')}${d.live ? ', session in progress' : ''}.</p>
    ${d.live ? '<button class="primary wide" data-action="open-live">Open the session in progress</button>' : ''}
    <div class="invite">
      <div><small>Invite code</small><b>${esc(d.group.inviteCode)}</b></div>
      <button class="ghost" data-action="copy-invite">Copy invite link</button>
    </div>
    <p class="hint">Anyone who opens the invite link and signs in joins this group and can enter scores.${owner ? ' <button class="link light" data-action="renew-invite">Make a new code</button> if the link got into the wrong hands.' : ''}</p>
    ${ui.tempPassword ? `<p class="notice" role="status">Temporary password for ${esc(ui.tempPassword.name)}: <b class="mono">${esc(ui.tempPassword.value)}</b><br>Pass it on now. It is not shown again, and their old password and sign-ins no longer work.</p>` : ''}
    <h3>You play as</h3>
    ${mine
      ? `<p class="hint">You are <b>${esc(mine.name)}</b>. Your matches are highlighted, History shows your stats, and only you or the owner can change your saved rating. Tap your name again to unlink.</p>`
      : `<p class="hint">Pick yourself from the saved players${pickable.some((r) => r.key === myKey) ? ' (the outlined name matches your account)' : ''}. This highlights your matches and gives you your own stats.</p>`}
    <div class="chips">${meChips}</div>
    ${mine ? '' : `<button class="ghost wide" data-action="link-new">Add me as a new player: ${esc(acct.user.name)}</button>`}
    <h3>Members</h3>
    ${members}
    <button class="ghost wide danger" data-action="leave-group">Leave this group</button>
  </section>`;
}

function signedIn(acct, ui) {
  const groups = acct.groups.map((g) => `<button class="chip${g.id === acct.group?.id ? ' on' : ''}" data-action="pick-group" data-gid="${esc(g.id)}" aria-pressed="${g.id === acct.group?.id}">${esc(g.name)}</button>`).join('');
  const local = ui.local || { roster: 0, history: 0 };
  return `
  <section class="card">
    <div class="split">
      <div><b>${esc(acct.user.name)}</b><br><small class="mail">${esc(acct.user.email)}</small></div>
      <button class="ghost" data-action="acct-logout">Sign out</button>
    </div>
    ${notice(ui)}
  </section>

  ${acct.groups.length ? `<section class="card">
    <h3>Your groups</h3>
    <div class="chips">${groups}</div>
    <p class="hint">Saved players, history and live sessions belong to the selected group.</p>
  </section>` : `<section class="card"><p class="notice">You are signed in but not in a group yet. Create one, or open an invite link from a friend.</p></section>`}

  ${acct.group ? groupCard(acct, ui) : ''}

  ${acct.group && (local.roster || local.history) ? `<section class="card">
    <h3>Bring over this phone's data</h3>
    <p class="hint">This phone has ${plural(local.roster, 'saved player', 'saved players')} and ${plural(local.history, 'past session', 'past sessions')} from before you signed in. Add them to ${esc(acct.group.name)} so everyone has them. Nothing is removed from this phone.</p>
    <button class="ghost wide" data-action="upload-local"${ui.busy ? ' disabled' : ''}>Add them to the group</button>
  </section>` : ''}

  <section class="card">
    <h3>Start or join a group</h3>
    <form class="addrow norate" data-submit="group-create" novalidate>
      <input type="text" name="name" placeholder="New group name" maxlength="40" autocomplete="off" autocapitalize="words" aria-label="New group name">
      <button type="submit" class="ghost">Create</button>
    </form>
    <form class="addrow norate" data-submit="group-join" novalidate>
      <input type="text" name="code" placeholder="Invite code" maxlength="40" autocomplete="off" autocapitalize="characters" spellcheck="false" aria-label="Invite code">
      <button type="submit" class="ghost">Join</button>
    </form>
  </section>

  <section class="card">
    <h3>Account</h3>
    <button class="ghost wide danger" data-action="acct-delete">Delete my account</button>
    <p class="hint">Deleting removes your sign-in and your memberships. Group history stays with the group.</p>
  </section>`;
}

export function accountView(acct, ui) {
  return `
  <header class="top slim">
    <button class="link" data-action="close-account">&lsaquo; Back</button>
    <h1>Account</h1>
    <span></span>
  </header>
  ${ui.pendingJoin && !acct.signedIn ? '<section class="card"><p class="notice">You have been invited to a group. Sign in or create an account to join it.</p></section>' : ''}
  ${acct.signedIn ? signedIn(acct, ui) : signedOut(ui)}`;
}
