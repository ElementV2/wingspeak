// Ready-made buttons, drawn in layers (Companion's graphics elements): a state ring around a glyph,
// the person's name underneath, then what the button says. Everything a tile shows comes from two
// feedbacks read as local variables (tile_state, tile_text), so a tile follows a rename, greys out
// when its person is deleted or WingSpeak is unreachable, and finds the person again by name.

import { NO_ROOM } from './state.js'
import { COLORS, GLYPHS, HALOS } from './icons.generated.js'

const number = (color) => parseInt(color.slice(1), 16)
const BACKGROUND = 0x0b0b0f
const WHITE = 0xffffff
const GREY = 0x82848e
const TRACK = 0x3a3a40

const expression = (value) => ({ isExpression: true, value })
const frame = (x, y, width, height) => ({ x, y, width, height })
const STATE = '$(local:state)'
const is = (...states) => `(${states.map((state) => `${STATE} == '${state}'`).join(' || ')})`
/** `a ? x : b ? y : otherwise`, from [[condition, value], …]. */
const pick = (cases, otherwise) => cases.reduceRight((rest, [condition, value]) => `${condition} ? ${value} : ${rest}`, otherwise)
const quote = (text) => `'${text}'`

/** What a tile says when it cannot act, whatever its role. */
const DEAD = [
	['offline', 'HORS LIGNE'],
	['gone', 'SUPPRIMÉ'],
	['twice', 'DOUBLON'],
]

// Positions are in percent of the button.
const RING = frame(20, 3, 60, 60)
const GLYPH = frame(35, 18, 30, 30)
const NAME = frame(2, 57, 96, 23)
const STATUS = frame(2, 78, 96, 19)
// Font sizes are on Companion's own scale (about 0.17 % of the button per unit).
const NAME_SIZE = 100
const STATUS_SIZE = 76

const ring = (id, name, color, value, enabled) => ({
	type: 'gauge',
	id,
	name,
	...RING,
	value,
	orientation: 'ring',
	startAngle: 225,
	endAngle: 135,
	ringWidth: 22,
	multiColour: false,
	trackStyle: 'dimmed',
	trackAmount: 40,
	stops: [{ value: 0, color, gradient: false }],
	...(enabled ? { enabled: expression(enabled) } : {}),
})

/**
 * The elements of a tile. `looks` says how each live state of the role is drawn:
 * { state, color (a key of COLORS; none: unlit), glyph, text (shown under the name) }.
 * `status` replaces the per-state text by one text with variables (the name of a group).
 */
function tileElements(looks, status) {
	const lit = looks.filter((look) => look.color)
	const litStates = lit.map((look) => look.state)
	const glyphs = [...new Set(looks.map((look) => look.glyph))]
	const dead = is(...DEAD.map(([state]) => state))
	const elements = [{ type: 'box', id: 'background', name: 'Fond', color: BACKGROUND }]

	for (const color of new Set(lit.map((look) => look.color))) {
		const states = lit.filter((look) => look.color === color).map((look) => look.state)
		elements.push({
			type: 'image',
			id: `halo_${color}`,
			name: `Halo (${states.join(', ')})`,
			base64Image: HALOS[color],
			fillMode: 'fill',
			enabled: expression(is(...states)),
		})
		elements.push(ring(`ring_${color}`, `Anneau (${states.join(', ')})`, number(COLORS[color]), 100, is(...states)))
	}
	// Under the lit rings: what is left when the state is unlit, unknown or dead.
	elements.splice(1, 0, ring('ring_off', 'Anneau éteint', TRACK, 0))

	for (const glyph of glyphs) {
		const states = looks.filter((look) => look.glyph === glyph).map((look) => look.state)
		// The first glyph is also the one of a tile that cannot act.
		const shown = glyph === glyphs[0] ? `!${is(...looks.filter((look) => look.glyph !== glyph).map((look) => look.state))}` : is(...states)
		elements.push({
			type: 'image',
			id: `glyph_${glyph}`,
			name: `Icône (${states.join(', ')})`,
			...GLYPH,
			base64Image: GLYPHS[glyph],
			...(glyphs.length > 1 ? { enabled: expression(shown) } : {}),
			opacity: expression(pick([[dead, 22], ...(litStates.length ? [[is(...litStates), 100]] : [])], 45)),
		})
	}

	const label = (id, name, text, bounds, properties) => ({
		type: 'text',
		id,
		name,
		text,
		...bounds,
		weight: 'bold',
		fontsizeAllowShrink: true,
		halign: 'center',
		valign: 'center',
		...properties,
	})
	elements.push(label('name', 'Nom', '$(local:name)', NAME, { fontsize: NAME_SIZE, color: expression(pick([[dead, GREY]], WHITE)) }))

	const deadText = DEAD.map(([state, text]) => [is(state), quote(text)])
	const stateColor = looks.map((look) => [is(look.state), look.color ? number(COLORS[look.color]) : GREY])
	if (status) {
		elements.push(label('status', 'État', status, STATUS, { fontsize: STATUS_SIZE, color: expression(pick(stateColor, GREY)), enabled: expression(`!${dead}`) }))
		elements.push(label('status_dead', 'État (hors service)', expression(pick(deadText, quote(''))), STATUS, { fontsize: STATUS_SIZE, color: GREY, enabled: expression(dead) }))
	} else {
		const text = looks.map((look) => [is(look.state), quote(look.text)])
		elements.push(label('status', 'État', expression(pick([...deadText, ...text], quote(''))), STATUS, { fontsize: STATUS_SIZE, color: expression(pick(stateColor, GREY)) }))
	}
	return elements
}

const MIC = [
	{ state: 'live', color: 'green', glyph: 'mic', text: 'MIC' },
	{ state: 'muted', color: 'red', glyph: 'micOff', text: 'COUPÉ' },
	{ state: 'deaf', color: 'orange', glyph: 'micOff', text: 'SOURDINE' },
]
const DEAF = [
	{ state: 'live', color: 'cyan', glyph: 'ear', text: 'CASQUE' },
	{ state: 'deaf', color: 'orange', glyph: 'earOff', text: 'SOURDINE' },
]
const BROADCAST = [
	{ state: 'off', glyph: 'megaphone', text: 'À TOUS' },
	{ state: 'on', color: 'blue', glyph: 'megaphone', text: 'À TOUS' },
]
const WHERE = [{ state: 'live', color: 'purple', glyph: 'group' }]
const ROOM = [
	{ state: 'away', glyph: 'enter' },
	{ state: 'here', color: 'green', glyph: 'enter' },
]

/**
 * { structure, presets } for setPresetDefinitions: every mic and every deafen together, then one
 * section per person (mic, deafen, talk to all, current group, one tile per group).
 */
export function buildPresets(info) {
	const presets = {}
	const structure = []
	const rooms = [...info.rooms.map((r) => ({ id: r.id, label: r.name })), { id: NO_ROOM, label: '(aucun groupe)' }]

	const tile = (name, p, role, elements, action, room = NO_ROOM, texts = []) => {
		const target = { person: p.id, name: p.name }
		const text = (what) => ({ variableType: 'feedback', variableName: what, feedbackId: 'tile_text', options: { ...target, what, room } })
		return {
			type: 'layered',
			name,
			canvas: { decoration: 'none' },
			elements,
			feedbacks: [],
			localVariables: [
				{ variableType: 'feedback', variableName: 'state', feedbackId: 'tile_state', options: { ...target, role, room } },
				text('name'),
				...texts.map(text),
			],
			steps: [{ down: action ? [{ actionId: action.id, options: { ...target, ...action.options } }] : [], up: [] }],
		}
	}
	const toggle = (id) => ({ id, options: { mode: 'toggle' } })
	const mic = (p) => tile(`Micro ${p.name}`, p, 'mic', tileElements(MIC), toggle('mute'))
	const deaf = (p) => tile(`Sourdine ${p.name}`, p, 'deaf', tileElements(DEAF), toggle('deaf'))

	// The overview sections: every mic, every deafen.
	const withMic = info.persons.filter((p) => p.hasMic)
	const withEar = info.persons.filter((p) => p.hasEar)
	for (const p of withMic) presets[`allmics_${p.id}`] = mic(p)
	for (const p of withEar) presets[`alldeaf_${p.id}`] = deaf(p)
	if (withMic.length) structure.push({ id: 'all_mics', name: 'Tous les micros', definitions: withMic.map((p) => `allmics_${p.id}`) })
	if (withEar.length) structure.push({ id: 'all_deafens', name: 'Toutes les sourdines', definitions: withEar.map((p) => `alldeaf_${p.id}`) })

	for (const p of info.persons) {
		const main = []
		const add = (id, preset) => {
			presets[id] = preset
			return id
		}
		if (p.hasMic) main.push(add(`mic_${p.id}`, mic(p)))
		if (p.hasEar) main.push(add(`deaf_${p.id}`, deaf(p)))
		if (p.hasMic) main.push(add(`all_${p.id}`, tile(`${p.name} parle à tous`, p, 'broadcast', tileElements(BROADCAST), toggle('broadcast'))))
		main.push(add(`where_${p.id}`, tile(`Groupe actuel de ${p.name}`, p, 'where', tileElements(WHERE, '$(local:room)'), null, NO_ROOM, ['room'])))
		const moves = rooms.map((r) =>
			add(
				`room_${p.id}_${r.id}`,
				tile(`${p.name} → ${r.label}`, p, 'room', tileElements(ROOM, '→ $(local:target)'), { id: 'room', options: { room: r.id } }, r.id, ['target'])
			)
		)
		structure.push({
			id: `person_${p.id}`,
			name: p.name,
			keywords: [p.name],
			definitions: [
				{ id: `person_${p.id}_main`, type: 'simple', name: 'Micro, casque, groupe actuel', presets: main },
				{ id: `person_${p.id}_rooms`, type: 'simple', name: 'Aller dans un groupe', presets: moves },
			],
		})
	}
	return { structure, presets }
}
