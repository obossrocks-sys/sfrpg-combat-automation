/**
 * v0.5.1: force fields and shield weapons.
 *
 * Force field armor upgrades (CRB 205): activating one (use the upgrade's card) gives temporary
 * Hit Points by its color; at the end of each of the wearer's turns it spends 1 charge for the next
 * round and its fast healing restores temporary HP up to that maximum. Out of charges, it shuts off.
 * Knocked to 0 temporary HP, it's inactive until the end of the wearer's next turn, when fast healing
 * restores some. Fortification (green and up) can turn a critical hit into a normal one.
 *
 * Shield weapons (Armory 54, the Shield special property): a hit wraps an ally in a force field that
 * absorbs the listed amount of damage until the start of the shooter's next turn. You can't shield yourself.
 *
 * Pure helpers are exported for the unit tests.
 */
import { MODULE_ID } from "./constants.js";
import { getSetting } from "./settings.js";

const FLAG = "forceField";
const SHIELDS = "shields";

/** CRB 205: color → [temporary HP, fast healing, fortification %]. */
export const FIELD_TABLE = {
    brown: [1, 1, 0], purple: [5, 2, 0], black: [10, 3, 0], white: [15, 4, 0], gray: [20, 5, 0],
    grey: [20, 5, 0], green: [25, 6, 20], red: [30, 7, 40], blue: [35, 8, 60], orange: [40, 9, 80],
    prismatic: [50, 10, 100]
};

/** Armory 54: shield projector models and their shield values. */
export const SHIELD_TABLE = { sentry: "1d4", defender: "2d6", guardian: "2d12", warden: "4d12" };

/** The color of a force field upgrade, from its name ("Force field, black"), or null. */
export function fieldColor(name) {
    const m = String(name ?? "").toLowerCase().match(/force\s*field\W+(\w+)/);
    return m && FIELD_TABLE[m[1]] ? m[1] : null;
}

export function fieldStats(name) {
    const c = fieldColor(name);
    if (!c) return null;
    const [temp, fastHealing, fortification] = FIELD_TABLE[c];
    return { color: c, temp, fastHealing, fortification };
}

/** The shield formula for a shield weapon (by model name, else its own damage formula), or null. */
export function shieldFormula(name, isShieldProp = false, ownFormula = "") {
    const n = String(name ?? "").toLowerCase();
    if (!/shield projector/.test(n) && !isShieldProp) return null;
    for (const [model, f] of Object.entries(SHIELD_TABLE)) if (n.includes(model)) return f;
    const own = String(ownFormula ?? "").replace(/\s*-\s*1\s*$/, "").trim();
    return own || "1d4";
}

/**
 * One end-of-turn step for an active field (pure). charges: what's left before paying.
 * Returns { charges, temp, down, active, healed, note }.
 */
export function fieldTick({ temp, stats, charges, down }) {
    if (charges < 1) return { charges: 0, temp, down: false, active: false, healed: 0, note: "out of charges: off" };
    const target = stats.temp;
    let healed = 0;
    let t = temp;
    if (t < target) {
        healed = Math.min(stats.fastHealing, target - t);
        t += healed;
    }
    return { charges: charges - 1, temp: t, down: false, active: true, healed, note: down ? "back up" : "" };
}

/** Absorb as much of amount as the shields allow (pure). Returns { amount, absorbed, shields }. */
export function absorb(amount, shields) {
    let left = amount;
    let absorbed = 0;
    const out = shields.map(s => ({ ...s }));
    for (const s of out) {
        if (left <= 0) break;
        const take = Math.min(s.left, left);
        s.left -= take;
        left -= take;
        absorbed += take;
    }
    return { amount: left, absorbed, shields: out.filter(s => s.left > 0) };
}

/* ---------- force fields ---------- */

const ffState = (item) => item?.flags?.[MODULE_ID]?.[FLAG] ?? {};
const chargesOf = (item) => Number(item?.system?.uses?.value ?? 0) || 0;

export function isForceField(item) {
    return item?.type === "upgrade" && !!fieldColor(item.name);
}

/** The actor's active force field upgrade, if any. */
export function activeField(actor) {
    return actor?.items?.find(i => isForceField(i) && ffState(i).active) ?? null;
}

async function setTemp(actor, temp, tempmax) {
    await actor.update({ "system.attributes.hp.temp": temp, "system.attributes.hp.tempmax": tempmax });
}

async function note(actor, text) {
    await ChatMessage.create({ speaker: ChatMessage.getSpeaker({ actor }), content: `<div class="sca-card sca-l3-tick"><div class="sca-line">${foundry.utils.escapeHTML(text)}</div></div>` });
}

/** Turn a force field on or off (the wearer's or GM's client). Returns true when it handled the use. */
export async function toggleField(item) {
    if (!getSetting("forceFields") || !isForceField(item) || !item.actor?.isOwner) return false;
    const actor = item.actor;
    const stats = fieldStats(item.name);
    const a = actor.system.attributes.hp;
    const temp = parseInt(a.temp) || 0;
    const tempmax = parseInt(a.tempmax) || 0;
    if (ffState(item).active) {
        // Off: the field's temporary HP go with it (any above its maximum came from elsewhere).
        const keep = Math.max(0, temp - stats.temp);
        await item.update({ [`flags.${MODULE_ID}.${FLAG}`]: { active: false, down: false } });
        await setTemp(actor, keep, keep ? tempmax : 0);
        await note(actor, `${actor.name}'s ${stats.color} force field shuts off.`);
        return true;
    }
    const other = activeField(actor);
    if (other) {
        ui.notifications.warn(`${other.name} is already active.`);
        return true;
    }
    const charges = chargesOf(item);
    if (charges < 1) {
        ui.notifications.warn(`${item.name} has no charges left.`);
        return true;
    }
    // The first round is paid on activation; each end of turn pays for the next.
    await item.update({ "system.uses.value": charges - 1, [`flags.${MODULE_ID}.${FLAG}`]: { active: true, down: false } });
    await setTemp(actor, Math.max(temp, stats.temp), Math.max(tempmax, stats.temp));
    await note(actor, `${actor.name}'s ${stats.color} force field hums on: ${stats.temp} temporary Hit Points, fast healing ${stats.fastHealing}. ${charges - 1} charge${charges - 1 === 1 ? "" : "s"} left.`);
    return true;
}

/** After damage (GM's client): a field knocked to 0 temporary HP is down until the end of the next turn. */
export async function afterDamage(actor, before, after) {
    const item = activeField(actor);
    if (!item || !(before.temp > 0 && after.temp <= 0)) return null;
    await item.update({ [`flags.${MODULE_ID}.${FLAG}.down`]: true });
    return "force field down until the end of its next turn";
}

/** Fortification: does this critical hit become a normal one? Returns { pct, d100, negated } or null. */
export async function fortify(actor) {
    const item = activeField(actor);
    if (!item || ffState(item).down) return null;
    const pct = fieldStats(item.name)?.fortification ?? 0;
    if (!pct) return null;
    const roll = await new Roll("1d100").evaluate();
    return { pct, d100: roll.total, negated: roll.total <= pct };
}

/** End of a creature's turn (active GM): pay the next round and heal, or shut off. */
async function tickField(actor) {
    const item = activeField(actor);
    if (!item) return;
    const stats = fieldStats(item.name);
    const a = actor.system.attributes.hp;
    const temp = parseInt(a.temp) || 0;
    const tempmax = parseInt(a.tempmax) || 0;
    const r = fieldTick({ temp, stats, charges: chargesOf(item), down: !!ffState(item).down });
    if (!r.active) {
        await item.update({ [`flags.${MODULE_ID}.${FLAG}`]: { active: false, down: false } });
        const keep = Math.max(0, temp - stats.temp);
        await setTemp(actor, keep, keep ? tempmax : 0);
        await note(actor, `${actor.name}'s ${stats.color} force field runs out of charges and shuts off.`);
        return;
    }
    await item.update({ "system.uses.value": r.charges, [`flags.${MODULE_ID}.${FLAG}`]: { active: true, down: false } });
    if (r.temp !== temp) await setTemp(actor, r.temp, Math.max(tempmax, r.temp));
    const bits = [];
    if (r.note) bits.push(r.note);
    if (r.healed) bits.push(`+${r.healed} temporary HP`);
    bits.push(`${r.charges} charge${r.charges === 1 ? "" : "s"} left`);
    await note(actor, `${actor.name}'s force field: ${bits.join(", ")}.`);
}

/* ---------- shield weapons ---------- */

export function isShieldWeapon(item) {
    if (item?.type !== "weapon") return false;
    return !!shieldFormula(item.name, !!item.system?.properties?.shield?.value, item.system?.damage?.parts?.[0]?.formula);
}

export function shieldsOf(actor) {
    return foundry.utils.deepClone(actor?.flags?.[MODULE_ID]?.[SHIELDS] ?? []);
}

export async function setShields(actor, list) {
    if (list.length) await actor.update({ [`flags.${MODULE_ID}.${SHIELDS}`]: list });
    else await actor.unsetFlag(MODULE_ID, SHIELDS);
}

/** Give a target a shield from a hit (GM's client). Returns the record. */
export async function giveShield(actor, { formula, sourceActorUuid, sourceName }) {
    const roll = await new Roll(formula).evaluate();
    const rec = { id: foundry.utils.randomID(), amount: roll.total, left: roll.total, formula, sourceActorUuid, sourceName };
    const list = shieldsOf(actor);
    list.push(rec);
    await setShields(actor, list);
    return rec;
}

export async function removeShield(actor, id) {
    const list = shieldsOf(actor).filter(s => s.id !== id);
    await setShields(actor, list);
}

/** Start of a creature's turn: the shields it gave others expire. */
async function expireShields(combat, sourceActor) {
    if (!sourceActor) return;
    for (const c of combat.combatants) {
        const actor = c.actor;
        const list = shieldsOf(actor);
        if (!list.length) continue;
        const keep = list.filter(s => s.sourceActorUuid !== sourceActor.uuid);
        if (keep.length !== list.length) await setShields(actor, keep);
    }
}

/* ---------- hooks ---------- */

const isActiveGM = () => game.users.activeGM?.isSelf;

/** Hook: updateCombat (active GM). End of the previous creature's turn ticks its field; start of a turn expires shields. */
export async function onCombatTurn(combat, changed) {
    if (!getSetting("forceFields") || !isActiveGM() || !combat?.started) return;
    if (!("turn" in changed || "round" in changed)) return;
    const prevId = combat.previous?.combatantId;
    const prev = prevId ? combat.combatants.get(prevId) : null;
    if (prev && prev.id !== combat.combatant?.id && prev.actor) await tickField(prev.actor);
    await expireShields(combat, combat.combatant?.actor);
}

/** Hook: deleteCombat (active GM). Shields don't outlast the fight. */
export async function onCombatEnd(combat) {
    if (!isActiveGM()) return;
    for (const c of combat.combatants) {
        if (shieldsOf(c.actor).length) await setShields(c.actor, []);
    }
}
