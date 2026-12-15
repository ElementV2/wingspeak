import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NO_ROOM, findTarget, tileState, tileText } from '../src/state.js'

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
const rooms = [
	{ id: 'r1', name: 'Plateau' },
	{ id: 'r2', name: 'Régie' },
]
const info = (persons, formerNames = {}) => ({ persons, rooms, formerNames })

test('a button finds its person by id, whatever the name it was made for', () => {
	const state = info([person('p1', 'Réalisateur')])
	assert.equal(findTarget(state, { person: 'p1', name: 'Réal' })?.id, 'p1')
})

test('someone deleted then created again is found by name, accents and case aside', () => {
	const state = info([person('p2', 'Réal')])
	assert.equal(findTarget(state, { person: 'p1', name: 'real' })?.id, 'p2')
	// A button of an older version has no name: WingSpeak remembers the one of that id.
	assert.equal(findTarget(info([person('p2', 'Réal')], { p1: 'Réal' }), { person: 'p1', name: '' })?.id, 'p2')
})

test('between two people with the same name, nothing is guessed', () => {
	const state = info([person('p2', 'Cadreur'), person('p3', 'Cadreur')])
	assert.equal(findTarget(state, { person: 'p1', name: 'Cadreur' }), undefined)
})

test('the mic tile is live, muted, or deaf (which wins over muted)', () => {
	const options = { person: 'p1', name: 'Réal', role: 'mic', room: NO_ROOM }
	assert.equal(tileState(info([person('p1', 'Réal')]), true, options), 'live')
	assert.equal(tileState(info([person('p1', 'Réal', { muted: true })]), true, options), 'muted')
	assert.equal(tileState(info([person('p1', 'Réal', { muted: true, deaf: true })]), true, options), 'deaf')
})

test('the deafen tile only follows the ear', () => {
	const options = { person: 'p1', name: 'Réal', role: 'deaf', room: NO_ROOM }
	assert.equal(tileState(info([person('p1', 'Réal', { muted: true })]), true, options), 'live')
	assert.equal(tileState(info([person('p1', 'Réal', { deaf: true })]), true, options), 'deaf')
})

test('the talk-to-all tile is on or off', () => {
	const options = { person: 'p1', name: 'Réal', role: 'broadcast', room: NO_ROOM }
	assert.equal(tileState(info([person('p1', 'Réal')]), true, options), 'off')
	assert.equal(tileState(info([person('p1', 'Réal', { broadcast: true })]), true, options), 'on')
})

test('a group tile is lit when the person is in that group, "no group" included', () => {
	const inR1 = info([person('p1', 'Réal', { room: 'r1' })])
	const nowhere = info([person('p1', 'Réal')])
	const to = (room) => ({ person: 'p1', name: 'Réal', role: 'room', room })
	assert.equal(tileState(inR1, true, to('r1')), 'here')
	assert.equal(tileState(inR1, true, to('r2')), 'away')
	assert.equal(tileState(inR1, true, to(NO_ROOM)), 'away')
	assert.equal(tileState(nowhere, true, to(NO_ROOM)), 'here')
})

test('the current-group tile is always live', () => {
	assert.equal(tileState(info([person('p1', 'Réal')]), true, { person: 'p1', name: 'Réal', role: 'where', room: NO_ROOM }), 'live')
})

test('WingSpeak unreachable wins over everything', () => {
	const options = { person: 'p1', name: 'Réal', role: 'mic', room: NO_ROOM }
	assert.equal(tileState(info([person('p1', 'Réal', { muted: true })]), false, options), 'offline')
	assert.equal(tileState(info([]), false, options), 'offline')
})

test('a deleted person is gone; a name now shared by two is a duplicate', () => {
	const options = { person: 'p1', name: 'Cadreur', role: 'mic', room: NO_ROOM }
	assert.equal(tileState(info([]), true, options), 'gone')
	assert.equal(tileState(info([person('p2', 'Cadreur'), person('p3', 'cadreur')]), true, options), 'twice')
})

test('the name on a tile follows a rename, and stays when the person is deleted', () => {
	const options = { person: 'p1', name: 'Réal', what: 'name', room: NO_ROOM }
	assert.equal(tileText(info([person('p1', 'Réalisateur')]), options), 'Réalisateur')
	assert.equal(tileText(info([]), options), 'Réal')
	assert.equal(tileText(info([], { p1: 'Ancien' }), { ...options, name: '' }), 'Ancien')
	assert.equal(tileText(info([]), { ...options, name: '' }), '?')
})

test('the current group of a person, by name', () => {
	const options = { person: 'p1', name: 'Réal', what: 'room', room: NO_ROOM }
	assert.equal(tileText(info([person('p1', 'Réal', { room: 'r2' })]), options), 'Régie')
	assert.equal(tileText(info([person('p1', 'Réal')]), options), 'aucun groupe')
	assert.equal(tileText(info([]), options), '')
})

test('the group a tile moves to, by name: it follows a rename of the group', () => {
	const to = (room) => ({ person: 'p1', name: 'Réal', what: 'target', room })
	const state = info([person('p1', 'Réal')])
	assert.equal(tileText(state, to('r1')), 'Plateau')
	assert.equal(tileText(state, to(NO_ROOM)), 'AUCUN')
	assert.equal(tileText(state, to('deleted')), '?')
})
