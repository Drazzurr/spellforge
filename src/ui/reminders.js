/*
 * Keyword reminder text, an idea taken from Magic Set Editor.
 * toggle(text) finds lines made only of keywords ("Flying, vigilance", "Ward {2}",
 * "Kicker {1}{R}") and adds the standard italic reminder after them, or, when every
 * keyword line already has one, takes them all off again. Works on Card Conjurer's
 * text codes: italics are {i}...{/i}.
 */
(function () {
  'use strict';
  const NUM = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
  const word = (n) => NUM[Number(n)] || String(n);
  const plural = (n, one, many) => (Number(n) === 1 ? one : many);
  const COST = '((?:\\{[^}]+\\})+|\\d+)'; // {2}{G} or a bare number

  // [pattern (whole keyword, case-insensitive), reminder (string or function of match groups)]
  const KEYWORDS = [
    ['flying', "This creature can't be blocked except by creatures with flying or reach."],
    ['reach', 'This creature can block creatures with flying.'],
    ['vigilance', "Attacking doesn't cause this creature to tap."],
    ['haste', 'This creature can attack and {T} as soon as it comes under your control.'],
    ['trample', "This creature can deal excess combat damage to the player or planeswalker it's attacking."],
    ['deathtouch', 'Any amount of damage this deals to a creature is enough to destroy it.'],
    ['lifelink', 'Damage dealt by this creature also causes you to gain that much life.'],
    ['first strike', 'This creature deals combat damage before creatures without first strike.'],
    ['double strike', 'This creature deals both first-strike and regular combat damage.'],
    ['menace', "This creature can't be blocked except by two or more creatures."],
    ['defender', "This creature can't attack."],
    ['hexproof', "This creature can't be the target of spells or abilities your opponents control."],
    ['shroud', "This creature can't be the target of spells or abilities."],
    ['indestructible', 'Damage and effects that say "destroy" don\'t destroy this.'],
    ['flash', 'You may cast this spell any time you could cast an instant.'],
    ['prowess', 'Whenever you cast a noncreature spell, this creature gets +1/+1 until end of turn.'],
    ['changeling', 'This card is every creature type.'],
    ['devoid', 'This card has no color.'],
    ['convoke', "Your creatures can help cast this spell. Each creature you tap while casting this spell pays for {1} or one mana of that creature's color."],
    ['delve', 'Each card you exile from your graveyard while casting this spell pays for {1}.'],
    ['cascade', 'When you cast this spell, exile cards from the top of your library until you exile a nonland card that costs less. You may cast it without paying its mana cost. Put the exiled cards on the bottom of your library in a random order.'],
    ['storm', 'When you cast this spell, copy it for each spell cast before it this turn. You may choose new targets for the copies.'],
    ['exalted', 'Whenever a creature you control attacks alone, that creature gets +1/+1 until end of turn.'],
    ['persist', "When this creature dies, if it had no -1/-1 counters on it, return it to the battlefield under its owner's control with a -1/-1 counter on it."],
    ['undying', "When this creature dies, if it had no +1/+1 counters on it, return it to the battlefield under its owner's control with a +1/+1 counter on it."],
    ['wither', 'This deals damage to creatures in the form of -1/-1 counters.'],
    ['infect', 'This creature deals damage to creatures in the form of -1/-1 counters and to players in the form of poison counters.'],
    ['affinity for artifacts', 'This spell costs {1} less to cast for each artifact you control.'],
    ['(plains|island|swamp|mountain|forest)walk', (m) => `This creature can't be blocked as long as defending player controls ${/^[aeiou]/i.test(m[1]) ? 'an' : 'a'} ${cap(m[1])}.`],
    ['protection from (white|blue|black|red|green)', (m) => `This creature can't be blocked, targeted, dealt damage, enchanted, or equipped by anything ${m[1].toLowerCase()}.`],
    [`ward ${COST}`, (m) => `Whenever this creature becomes the target of a spell or ability an opponent controls, counter it unless that player pays ${cost(m[1])}.`],
    [`kicker ${COST}`, (m) => `You may pay an additional ${cost(m[1])} as you cast this spell.`],
    [`cycling ${COST}`, (m) => `${cost(m[1])}, Discard this card: Draw a card.`],
    [`equip ${COST}`, (m) => `${cost(m[1])}: Attach to target creature you control. Equip only as a sorcery.`],
    [`flashback ${COST}`, () => 'You may cast this card from your graveyard for its flashback cost. Then exile it.'],
    [`madness ${COST}`, () => 'If you discard this card, discard it into exile. When you do, cast it for its madness cost or put it into your graveyard.'],
    [`evoke ${COST}`, () => "You may cast this spell for its evoke cost. If you do, it's sacrificed when it enters."],
    [`dash ${COST}`, () => "You may cast this spell for its dash cost. If you do, it gains haste, and it's returned from the battlefield to its owner's hand at the beginning of the next end step."],
    [`unearth ${COST}`, (m) => `${cost(m[1])}: Return this card from your graveyard to the battlefield. It gains haste. Exile it at the beginning of the next end step or if it would leave the battlefield. Unearth only as a sorcery.`],
    ['toxic (\\d+)', (m) => `Players dealt combat damage by this creature also get ${word(m[1])} poison ${plural(m[1], 'counter', 'counters')}.`],
    ['crew (\\d+)', (m) => `Tap any number of untapped creatures you control with total power ${m[1]} or more: This Vehicle becomes an artifact creature until end of turn.`],
    ['annihilator (\\d+)', (m) => `Whenever this creature attacks, defending player sacrifices ${word(m[1])} ${plural(m[1], 'permanent', 'permanents')}.`],
    ['afterlife (\\d+)', (m) => `When this creature dies, create ${word(m[1])} 1/1 white and black Spirit creature ${plural(m[1], 'token', 'tokens')} with flying.`],
    ['bushido (\\d+)', (m) => `Whenever this creature blocks or becomes blocked, it gets +${m[1]}/+${m[1]} until end of turn.`],
    ['rampage (\\d+)', (m) => `Whenever this creature becomes blocked, it gets +${m[1]}/+${m[1]} until end of turn for each creature blocking it beyond the first.`],
    ['fading (\\d+)', (m) => `This enters with ${word(m[1])} fade ${plural(m[1], 'counter', 'counters')} on it. At the beginning of your upkeep, remove a fade counter from it. If you can't, sacrifice it.`],
    ['vanishing (\\d+)', (m) => `This enters with ${word(m[1])} time ${plural(m[1], 'counter', 'counters')} on it. At the beginning of your upkeep, remove a time counter from it. When the last is removed, sacrifice it.`],
  ].map(([src, text]) => [new RegExp(`^${src}$`, 'i'), text]);

  function cap(s) {
    return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
  }
  // A bare number cost ("Ward 2") reads as {2}.
  function cost(c) {
    return /^\d+$/.test(c) ? `{${c}}` : c;
  }

  const TAIL = /\s*\{i\}\([^{}]*(?:\{(?!\/?i\})[^{}]*\}[^{}]*)*\)\{\/i\}\s*$/;

  // Returns the reminder for a whole line of keywords, or '' if any part isn't a keyword.
  function reminderFor(line) {
    const parts = line.split(/\s*[,;]\s*/).filter(Boolean);
    if (!parts.length) return '';
    const out = [];
    for (const part of parts) {
      const hit = KEYWORDS.find(([re]) => re.test(part.trim()));
      if (!hit) return '';
      const text = hit[1];
      out.push(typeof text === 'function' ? text(part.trim().match(hit[0])) : text);
    }
    return out.join(' ');
  }

  function toggle(text) {
    // CC splits paragraphs on real newlines and on {lns}; keep those separators as they are.
    const pieces = String(text || '').split(/(\n|\{lns\})/);
    const lines = [];
    for (let i = 0; i < pieces.length; i += 2) {
      const raw = pieces[i];
      if (/\{(flavor|divider)\}/i.test(raw)) break; // nothing after the flavor bar is rules text
      const bare = raw.replace(TAIL, '');
      const rem = reminderFor(bare.trim());
      if (rem) lines.push({ i, bare, rem, has: bare !== raw });
    }
    if (!lines.length) return { text, count: 0, added: false };
    const add = lines.some((l) => !l.has);
    let count = 0;
    for (const l of lines) {
      if (add && !l.has) {
        pieces[l.i] = `${l.bare.replace(/\s+$/, '')} {i}(${l.rem}){/i}`;
        count++;
      } else if (!add) {
        pieces[l.i] = l.bare.replace(/\s+$/, '');
        count++;
      }
    }
    return { text: pieces.join(''), count, added: add };
  }

  const api = { toggle, reminderFor };
  if (typeof window !== 'undefined') window.spellforgeReminders = api;
  if (typeof module !== 'undefined') module.exports = api;
})();
