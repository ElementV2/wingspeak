import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildPresets } from '../src/presets.js'
import { GLYPHS } from '../src/icons.generated.js'

const person = (id, name, extra = {}) => ({
	id,
	name,
	room: null,
	muted: false,
	deaf: false,
	broadcast: false,
	hasMic: true,
	hasEar: true,
	...extra,
})
const info = {
	persons: [person('p1', 'Réal'), person('p2', 'Cadreur 1', { hasEar: false }), person('p3', 'Invité', { hasMic: false })],
	rooms: [
		{ id: 'r1', name: 'Plateau' },
		{ id: 'r2', name: 'Régie' },
	],
}

const referencedIds = (structure) =>
	structure.flatMap((section) =>
		section.definitions.flatMap((definition) => (typeof definition === 'string' ? [definition] : definition.presets))
	)
const actionsOf = (preset) => preset.steps.flatMap((step) => [...step.down, ...step.up])
const local = (preset, name) => preset.localVariables.find((v) => v.variableName === name)

test('every preset listed in the structure is defined, and the other way round', () => {
	const { structure, presets } = buildPresets(info)
	const referenced = referencedIds(structure)
	assert.deepEqual([...referenced].sort(), Object.keys(presets).sort())
	assert.equal(new Set(referenced).size, referenced.length)
	const sectionIds = structure.map((section) => section.id)
	assert.equal(new Set(sectionIds).size, sectionIds.length)
})

test('presets are layered buttons without a top bar', () => {
	const { presets } = buildPresets(info)
	for (const [id, preset] of Object.entries(presets)) {
		assert.equal(preset.type, 'layered', id)
		assert.equal(preset.canvas.decoration, 'none', id)
	}
})

test('every local variable an element reads is fed by a feedback of the module', () => {
	const { presets } = buildPresets(info)
	for (const [id, preset] of Object.entries(presets)) {
		const declared = new Set(preset.localVariables.map((v) => v.variableName))
		const read = new Set([...JSON.stringify(preset.elements).matchAll(/\$\(local:([a-z_]+)\)/g)].map((m) => m[1]))
		assert.ok(read.size > 0, id)
		for (const name of read) assert.ok(declared.has(name), `${id} reads $(local:${name})`)
		for (const variable of preset.localVariables) {
			assert.equal(variable.variableType, 'feedback', id)
			assert.ok(['tile_state', 'tile_text'].includes(variable.feedbackId), `${id}: ${variable.feedbackId}`)
		}
	}
})

test('the overview sections come first: every mic, then every deafen', () => {
	const { structure } = buildPresets(info)
	assert.deepEqual(
		structure.slice(0, 2).map((section) => section.id),
		['all_mics', 'all_deafens']
	)
	assert.deepEqual(referencedIds([structure[0]]), ['allmics_p1', 'allmics_p2'])
	assert.deepEqual(referencedIds([structure[1]]), ['alldeaf_p1', 'alldeaf_p3'])
})

test('each person has a section, found by their name', () => {
	const { structure } = buildPresets(info)
	const section = structure.find((entry) => entry.id === 'person_p2')
	assert.equal(section.name, 'Cadreur 1')
	assert.deepEqual(section.keywords, ['Cadreur 1'])
})

test('the mic tile toggles the mic of that person and shows the mic glyphs', () => {
	const { presets } = buildPresets(info)
	const tile = presets.mic_p1
	assert.deepEqual(actionsOf(tile), [{ actionId: 'mute', options: { person: 'p1', name: 'Réal', mode: 'toggle' } }])
	assert.deepEqual(local(tile, 'state').options, { person: 'p1', name: 'Réal', role: 'mic', room: 'none' })
	assert.deepEqual(local(tile, 'name').options, { person: 'p1', name: 'Réal', what: 'name', room: 'none' })
	const images = tile.elements.filter((element) => element.type === 'image').map((element) => element.base64Image)
	assert.ok(images.includes(GLYPHS.mic))
	assert.ok(images.includes(GLYPHS.micOff))
})

test('the deafen and talk-to-all tiles call their action', () => {
	const { presets } = buildPresets(info)
	assert.deepEqual(actionsOf(presets.deaf_p1), [{ actionId: 'deaf', options: { person: 'p1', name: 'Réal', mode: 'toggle' } }])
	assert.deepEqual(actionsOf(presets.all_p1), [{ actionId: 'broadcast', options: { person: 'p1', name: 'Réal', mode: 'toggle' } }])
	assert.equal(local(presets.deaf_p1, 'state').options.role, 'deaf')
	assert.equal(local(presets.all_p1, 'state').options.role, 'broadcast')
})

test('no mic, no mic tiles; no ear, no deafen tile', () => {
	const { presets } = buildPresets(info)
	assert.equal(presets.mic_p3, undefined)
	assert.equal(presets.all_p3, undefined)
	assert.equal(presets.allmics_p3, undefined)
	assert.equal(presets.deaf_p2, undefined)
	assert.equal(presets.alldeaf_p2, undefined)
	assert.ok(presets.deaf_p3)
	assert.ok(presets.mic_p2)
})

test('the current-group tile does nothing when pressed', () => {
	const { presets } = buildPresets(info)
	assert.deepEqual(actionsOf(presets.where_p1), [])
	assert.equal(local(presets.where_p1, 'room').options.what, 'room')
})

test('one tile per group, and one for no group, each moving the person there', () => {
	const { presets } = buildPresets(info)
	for (const room of ['r1', 'r2', 'none']) {
		const tile = presets[`room_p1_${room}`]
		assert.deepEqual(actionsOf(tile), [{ actionId: 'room', options: { person: 'p1', name: 'Réal', room } }])
		assert.deepEqual(local(tile, 'state').options, { person: 'p1', name: 'Réal', role: 'room', room })
		assert.deepEqual(local(tile, 'target').options, { person: 'p1', name: 'Réal', what: 'target', room })
	}
})
