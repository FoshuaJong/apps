// Settings popover: theme (yours only), sound, the eye-contact ending (shared
// by the room), copy link, leave.

import { h, icon, setText } from './dom.js';
import { themePicker } from './lobby.js';

export class SettingsPopover {
  /**
   * @param {object} deps
   * @param {(action: object) => void} deps.act
   * @param {(theme: string) => void} deps.onTheme
   * @param {() => void} deps.toggleMute
   * @param {() => boolean} deps.isMuted
   * @param {() => Promise<boolean>} deps.copyLink
   */
  constructor(deps) {
    this.deps = deps;
    this.themes = themePicker((theme) => deps.onTheme(theme));
    this.sound = h('input', { type: 'checkbox', class: 'switch', on: { change: () => { deps.toggleMute(); this.sync(); } } });
    this.finale = h('input', { type: 'checkbox', class: 'switch', on: { change: () => deps.act({ type: 'finale', on: this.finale.checked }) } });
    this.finaleNote = h('span', { class: 'setting-note' });
    this.copyBtn = h('button', { class: 'btn quiet small', on: { click: () => this.copy() } }, icon('link', 14), h('span', { text: 'Copy room link' }));
    this.el = h('div', { class: 'popover settings', hidden: true, attrs: { role: 'dialog', 'aria-label': 'Settings' } },
      h('h2', { class: 'popover-title', text: 'Settings' }),
      h('span', { class: 'form-label', text: 'Theme · only on your screen' }), this.themes.el,
      h('label', { class: 'setting-row' }, h('span', { text: 'Sounds' }), this.sound),
      h('label', { class: 'setting-row' }, h('span', {}, h('span', { text: 'Eye-contact ending' }), this.finaleNote), this.finale),
      h('div', { class: 'setting-links' }, this.copyBtn, h('a', { class: 'link', href: '/thirty-six/', text: 'Leave room' })));
    document.addEventListener('pointerdown', (e) => {
      if (!this.el.hidden && !this.el.contains(e.target) && !(this.anchor && this.anchor.contains(e.target))) this.close();
    });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.close(); });
  }

  open(anchor) {
    this.anchor = anchor;
    this.sync();
    this.el.hidden = !this.el.hidden;
  }

  close() {
    this.el.hidden = true;
  }

  update(view) {
    this.view = view;
    this.sync();
  }

  sync() {
    this.themes.sync();
    this.sound.checked = !this.deps.isMuted();
    const v = this.view;
    if (!v) return;
    this.finale.checked = Boolean(v.settings.finale);
    const locked = v.finaleDrawn || v.phase === 'done';
    this.finale.disabled = locked;
    setText(this.finaleNote, locked ? 'already played' : 'for both of you · after Set III');
  }

  async copy() {
    const ok = await this.deps.copyLink();
    const label = this.copyBtn.querySelector('span:last-child');
    label.textContent = ok ? 'Copied' : 'Copy failed';
    setTimeout(() => { label.textContent = 'Copy room link'; }, 1500);
  }
}
