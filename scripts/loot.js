/**
 * v0.5.1: dragging loot from an Item Piles pile onto a character sheet.
 *
 * sfrpg's sheet moves an item dragged from another actor itself, on the player's client: the copy
 * lands, but deleting it from a pile the player doesn't own fails ("lacks permission to update
 * Token"), so the item stays on the body too. When the source is a pile the user can't change, this
 * hands the move to Item Piles instead, which runs it on the GM's client like its Take button.
 */
import { MODULE_ID } from "./constants.js";
import { getSetting } from "./settings.js";

/** The pile document (token or actor) an item sits on, or null. */
function pileOf(item) {
    const API = game.itempiles?.API;
    const actor = item?.parent;
    if (!API || !(actor instanceof Actor)) return null;
    const doc = actor.token ?? actor;
    try {
        return API.isValidItemPile(doc) ? doc : null;
    } catch {
        return null;
    }
}

/** Hook: dropActorSheetData (any client). Returning false stops sfrpg's own move. */
export function onDropActorSheetData(actor, sheet, data) {
    if (!getSetting("pileDrag")) return;
    if (data?.type !== "Item" || !data.uuid || !actor?.isOwner) return;
    let item = null;
    try {
        item = fromUuidSync(data.uuid);
    } catch {
        return;
    }
    if (!item || item.parent === actor) return;
    const pile = pileOf(item);
    if (!pile || item.parent.isOwner) return; // the GM's own drags work as sfrpg does them
    const quantity = Number(item.system?.quantity ?? 1) || 1;
    game.itempiles.API.transferItems(pile, actor, [{ _id: item.id, quantity }])
        .catch(err => {
            console.error(`${MODULE_ID} |`, err);
            ui.notifications.warn("Couldn't take that item. Try the Take button in the loot window.");
        });
    return false;
}
