// What a button shows, computed from WingSpeak's state: no Companion API here, so it is tested alone.
//
// A button targets a person by their id (renaming them keeps the button), with their name kept
// as a fallback: someone deleted then created again under that name is found again.

/** The value of the "group" option that means "in no group". */
export const NO_ROOM = 'none'

/** Accents, case and spaces do not matter when a name is matched. */
export const norm = (s) =>
	String(s ?? '')
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.trim()

/** Everyone called that (accents and case aside). */
export function named(info, n) {
	const name = norm(n)
	return name ? info.persons.filter((x) => norm(x.name) === name) : []
}

/**
 * The person a button means: by id (kept through a rename), else by the name it was made for
 * (someone deleted then created again under that name). Undefined when nobody matches.
 */
export function findTarget(info, options) {
	const byId = info.persons.find((p) => p.id === options.person)
	if (byId) return byId
	// The name WingSpeak remembers for that id (works for buttons of any version), else the button's;
	// only when one person has it: between two people with the same name, nothing is guessed.
	for (const n of [info.formerNames?.[options.person], options.name]) {
		const same = named(info, n)
		if (same.length === 1) return same[0]
	}
	return undefined
}

/** Gone, and its name now belongs to several people: the button cannot tell which one. */
export function isTwice(info, options) {
	return [info.formerNames?.[options.person], options.name].some((n) => named(info, n).length > 1)
}

export function roomName(info, id) {
	return id ? (info.rooms.find((r) => r.id === id)?.name ?? '') : ''
}

/** The name to show for a button: the person's, else the one the button remembers. */
export function shownName(info, options) {
	return findTarget(info, options)?.name ?? (options.name || info.formerNames?.[options.person] || '?')
}

/**
 * The state a ready-made tile draws, by role:
 * - any role: `offline` (WingSpeak unreachable), `gone` (person deleted), `twice` (name shared by two);
 * - mic: `live`, `muted`, `deaf`; deaf: `live`, `deaf`; broadcast: `on`, `off`;
 * - room: `here`, `away`; where: `live`.
 */
export function tileState(info, connected, options) {
	if (!connected) return 'offline'
	const p = findTarget(info, options)
	if (!p) return isTwice(info, options) ? 'twice' : 'gone'
	switch (options.role) {
		case 'mic':
			return p.deaf ? 'deaf' : p.muted ? 'muted' : 'live'
		case 'deaf':
			return p.deaf ? 'deaf' : 'live'
		case 'broadcast':
			return p.broadcast ? 'on' : 'off'
		case 'room':
			return (p.room ?? NO_ROOM) === options.room ? 'here' : 'away'
		default:
			return 'live'
	}
}

/** A text of a ready-made tile: the person's `name`, their current `room`, or the `target` group of the tile. */
export function tileText(info, options) {
	switch (options.what) {
		case 'room': {
			const p = findTarget(info, options)
			return p ? roomName(info, p.room) || 'aucun groupe' : ''
		}
		case 'target':
			return options.room === NO_ROOM ? 'AUCUN' : roomName(info, options.room) || '?'
		default:
			return shownName(info, options)
	}
}
