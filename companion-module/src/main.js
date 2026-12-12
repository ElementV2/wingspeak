// WingSpeak module for Bitfocus Companion.
// Actions go to WingSpeak's HTTP API (/api/companion/…); the state comes back live through
// /api/companion/events (Server-Sent Events), so buttons follow every change, from anywhere.

import { InstanceBase, InstanceStatus, runEntrypoint, combineRgb } from '@companion-module/base'

/** WingSpeak unreachable: tried again after 1 s, then 2, 4, 8… up to 15 s (never a stream of attempts). */
const RETRY_MIN_MS = 1000
const RETRY_MAX_MS = 15000
/** A button press that gets no answer by then is given up (the next press goes through). */
const POST_TIMEOUT_MS = 3000
/** WingSpeak pings every 5 s: past this without anything, the link is dead. */
const SILENCE_MS = 15000
const NO_ROOM = 'none'

const C = {
	black: combineRgb(0, 0, 0),
	white: combineRgb(255, 255, 255),
	red: combineRgb(204, 0, 0),
	orange: combineRgb(230, 110, 0),
	blue: combineRgb(0, 90, 200),
	green: combineRgb(0, 150, 60),
	grey: combineRgb(45, 45, 45),
	dim: combineRgb(130, 130, 130),
}

/** A name as a variable id: muted_real, room_cadreur_1. */
const slug = (s) =>
	s
		.normalize('NFD')
		.replace(/[̀-ͯ]/g, '')
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '_')
		.replace(/^_|_$/g, '') || 'x'

const MODES = [
	{ id: 'toggle', label: 'Basculer' },
	{ id: 'on', label: 'Activer' },
	{ id: 'off', label: 'Désactiver' },
]

class WingSpeakInstance extends InstanceBase {
	/** @type {{ persons: { id: string, name: string, room: string | null, muted: boolean, deaf: boolean, broadcast: boolean, hasMic: boolean, hasEar: boolean }[], rooms: { id: string, name: string }[] }} */
	info = { persons: [], rooms: [] }
	connected = false
	listSignature = ''
	abort = null
	retryTimer = null
	silenceTimer = null
	retryMs = RETRY_MIN_MS

	async init(config) {
		this.config = config
		this.defineAll()
		this.connect()
	}

	async destroy() {
		this.stop()
	}

	async configUpdated(config) {
		this.config = config
		this.retryMs = RETRY_MIN_MS
		this.connect()
	}

	getConfigFields() {
		return [
			{ type: 'static-text', id: 'info', width: 12, label: '', value: "L'adresse exacte est dans WingSpeak : Options › Accès › Stream Deck (Companion)." },
			{ type: 'textinput', id: 'host', label: 'Adresse IP du PC WingSpeak', width: 8, default: '127.0.0.1' },
			{ type: 'number', id: 'port', label: 'Port', width: 4, default: 7300, min: 1, max: 65535 },
			{ type: 'textinput', id: 'pin', label: 'Code régie (si défini)', width: 6, default: '' },
		]
	}

	// ───────────── link ─────────────

	base() {
		return `http://${String(this.config.host || '').trim()}:${this.config.port || 7300}/api/companion`
	}

	query() {
		return this.config.pin ? `?pin=${encodeURIComponent(this.config.pin)}` : ''
	}

	setConnected(on) {
		if (this.connected === on) return
		this.connected = on
		this.setVariableValues({ connected: on })
		this.checkFeedbacks('offline')
	}

	stop() {
		this.abort?.abort()
		this.abort = null
		clearTimeout(this.retryTimer)
		clearTimeout(this.silenceTimer)
	}

	connect() {
		this.stop()
		this.setConnected(false)
		if (!String(this.config.host || '').trim()) {
			this.updateStatus(InstanceStatus.BadConfig, 'Adresse IP manquante')
			return
		}
		this.updateStatus(InstanceStatus.Connecting)
		const abort = new AbortController()
		this.abort = abort
		this.listen(abort).catch((e) => {
			if (this.abort !== abort) return // replaced or stopped on purpose
			this.setConnected(false)
			this.updateStatus(InstanceStatus.ConnectionFailure, e?.message || String(e))
			this.retryTimer = setTimeout(() => this.connect(), this.retryMs)
			this.retryMs = Math.min(this.retryMs * 2, RETRY_MAX_MS)
		})
	}

	/** Reads the event stream until it ends: each `data:` block is the whole state. */
	async listen(abort) {
		const res = await fetch(`${this.base()}/events${this.query()}`, { signal: abort.signal })
		if (res.status === 401) {
			this.stop()
			this.updateStatus(InstanceStatus.AuthenticationFailure, 'Code régie manquant ou faux')
			return
		}
		if (!res.ok || !res.body) throw new Error(`WingSpeak répond ${res.status}`)
		this.updateStatus(InstanceStatus.Ok)
		this.setConnected(true)
		this.retryMs = RETRY_MIN_MS
		const watchdog = () => {
			clearTimeout(this.silenceTimer)
			this.silenceTimer = setTimeout(() => abort.abort(), SILENCE_MS)
		}
		watchdog()
		const decoder = new TextDecoder()
		let buf = ''
		for await (const chunk of res.body) {
			watchdog()
			buf += decoder.decode(chunk, { stream: true })
			let end
			while ((end = buf.indexOf('\n\n')) >= 0) {
				const block = buf.slice(0, end)
				buf = buf.slice(end + 2)
				const data = block
					.split('\n')
					.filter((l) => l.startsWith('data:'))
					.map((l) => l.slice(5).trim())
					.join('\n')
				if (data) this.onState(JSON.parse(data))
			}
		}
		throw new Error('Connexion à WingSpeak perdue')
	}

	async post(path) {
		try {
			const res = await fetch(`${this.base()}/${path}${this.query()}`, { method: 'POST', signal: AbortSignal.timeout(POST_TIMEOUT_MS) })
			if (!res.ok) {
				const body = await res.json().catch(() => ({}))
				this.log('warn', `WingSpeak : ${body.error || res.status}`)
			}
		} catch (e) {
			this.log('error', `WingSpeak injoignable : ${e?.message || e}`)
		}
	}

	// ───────────── state ─────────────

	onState(info) {
		this.info = info
		// Lists (dropdowns, presets, variables) only change when people or groups do, not on a mute.
		const sig = JSON.stringify([info.persons.map((p) => [p.id, p.name, p.hasMic, p.hasEar]), info.rooms])
		if (sig !== this.listSignature) {
			this.listSignature = sig
			this.defineAll()
		}
		const roomName = new Map(info.rooms.map((r) => [r.id, r.name]))
		const values = { connected: true }
		for (const p of info.persons) {
			const s = slug(p.name)
			values[`muted_${s}`] = p.muted
			values[`deaf_${s}`] = p.deaf
			values[`broadcast_${s}`] = p.broadcast
			values[`room_${s}`] = p.room ? (roomName.get(p.room) ?? '') : ''
		}
		this.setVariableValues(values)
		this.checkFeedbacks('muted', 'deaf', 'broadcast', 'in_room')
	}

	person(id) {
		return this.info.persons.find((p) => p.id === id)
	}

	defineAll() {
		const persons = this.info.persons.map((p) => ({ id: p.id, label: p.name }))
		const rooms = [...this.info.rooms.map((r) => ({ id: r.id, label: r.name })), { id: NO_ROOM, label: '(aucun groupe)' }]
		const personOpt = { type: 'dropdown', id: 'person', label: 'Personne', choices: persons, default: persons[0]?.id ?? '' }
		const roomOpt = { type: 'dropdown', id: 'room', label: 'Groupe', choices: rooms, default: rooms[0].id }
		const modeOpt = { type: 'dropdown', id: 'mode', label: 'Action', choices: MODES, default: 'toggle' }
		const toggle = (path) => ({ options }) => this.post(`${path}/${encodeURIComponent(options.person)}/${options.mode}`)

		this.setActionDefinitions({
			mute: { name: 'Micro : couper / rétablir', options: [personOpt, modeOpt], callback: toggle('mute') },
			deaf: { name: 'Sourdine : couper casque + micro', options: [personOpt, modeOpt], callback: toggle('deaf') },
			broadcast: { name: 'Parler à tous les groupes', options: [personOpt, modeOpt], callback: toggle('broadcast') },
			room: {
				name: 'Groupe : déplacer une personne',
				options: [personOpt, roomOpt],
				callback: ({ options }) => this.post(`room/${encodeURIComponent(options.person)}/${encodeURIComponent(options.room)}`),
			},
		})

		const flag = (key) => ({ options }) => !!this.person(options.person)?.[key]
		this.setFeedbackDefinitions({
			muted: { type: 'boolean', name: 'Micro coupé', defaultStyle: { bgcolor: C.red, color: C.white }, options: [personOpt], callback: flag('muted') },
			deaf: { type: 'boolean', name: 'En sourdine (casque coupé)', defaultStyle: { bgcolor: C.orange, color: C.white }, options: [personOpt], callback: flag('deaf') },
			broadcast: { type: 'boolean', name: 'Parle à tous', defaultStyle: { bgcolor: C.blue, color: C.white }, options: [personOpt], callback: flag('broadcast') },
			in_room: {
				type: 'boolean',
				name: 'Dans le groupe',
				defaultStyle: { bgcolor: C.green, color: C.white },
				options: [personOpt, roomOpt],
				callback: ({ options }) => {
					const p = this.person(options.person)
					return !!p && (p.room ?? NO_ROOM) === options.room
				},
			},
			offline: {
				type: 'boolean',
				name: 'WingSpeak injoignable',
				defaultStyle: { bgcolor: C.grey, color: C.dim },
				options: [],
				callback: () => !this.connected,
			},
		})

		const vars = [{ variableId: 'connected', name: 'Connecté à WingSpeak' }]
		for (const p of this.info.persons) {
			const s = slug(p.name)
			vars.push({ variableId: `muted_${s}`, name: `${p.name} : micro coupé` })
			vars.push({ variableId: `deaf_${s}`, name: `${p.name} : en sourdine` })
			vars.push({ variableId: `broadcast_${s}`, name: `${p.name} : parle à tous` })
			vars.push({ variableId: `room_${s}`, name: `${p.name} : groupe` })
		}
		this.setVariableDefinitions(vars)
		this.setPresetDefinitions(this.buildPresets(rooms))
	}

	/**
	 * Ready-made buttons, each with its colour feedback (and grey while WingSpeak is unreachable):
	 * one page per person (mic, deafen, talk to all, current group, a button per group), plus all
	 * the mics and all the deafens together.
	 */
	buildPresets(rooms) {
		const out = {}
		const offline = { feedbackId: 'offline', options: {}, style: { bgcolor: C.grey, color: C.dim } }
		const button = (category, name, text, actionId, options, feedbacks) => ({
			type: 'button',
			category,
			name,
			style: { text, size: 'auto', color: C.white, bgcolor: C.black },
			steps: [{ down: actionId ? [{ actionId, options }] : [], up: [] }],
			feedbacks: [...feedbacks, offline],
		})
		const mic = (p, category) =>
			button(category, `Micro ${p.name}`, `${p.name}\\nMIC`, 'mute', { person: p.id, mode: 'toggle' }, [
				{ feedbackId: 'muted', options: { person: p.id }, style: { bgcolor: C.red, color: C.white, text: `${p.name}\\nMIC OFF` } },
				{ feedbackId: 'deaf', options: { person: p.id }, style: { bgcolor: C.orange, color: C.white, text: `${p.name}\\nSOURDINE` } },
			])
		const deaf = (p, category) =>
			button(category, `Sourdine ${p.name}`, `${p.name}\\nCASQUE`, 'deaf', { person: p.id, mode: 'toggle' }, [
				{ feedbackId: 'deaf', options: { person: p.id }, style: { bgcolor: C.orange, color: C.white, text: `${p.name}\\nSOURDINE` } },
			])

		for (const p of this.info.persons) {
			const cat = `Personne : ${p.name}`
			const s = slug(p.name)
			if (p.hasMic) out[`mic_${p.id}`] = mic(p, cat)
			if (p.hasEar) out[`deaf_${p.id}`] = deaf(p, cat)
			if (p.hasMic)
				out[`all_${p.id}`] = button(cat, `${p.name} parle à tous`, `${p.name}\\nÀ TOUS`, 'broadcast', { person: p.id, mode: 'toggle' }, [
					{ feedbackId: 'broadcast', options: { person: p.id }, style: { bgcolor: C.blue, color: C.white } },
				])
			out[`where_${p.id}`] = button(cat, `Groupe actuel de ${p.name}`, `${p.name}\\n$(wingspeak:room_${s})`, null, {}, [])
			for (const r of rooms) {
				out[`room_${p.id}_${r.id}`] = button(
					cat,
					`${p.name} → ${r.label}`,
					`${p.name}\\n→ ${r.id === NO_ROOM ? 'AUCUN' : r.label}`,
					'room',
					{ person: p.id, room: r.id },
					[{ feedbackId: 'in_room', options: { person: p.id, room: r.id }, style: { bgcolor: C.green, color: C.white } }],
				)
			}
		}
		// The overview pages first in Companion's list: every mic, every deafen.
		const all = {}
		for (const p of this.info.persons) if (p.hasMic) all[`allmics_${p.id}`] = mic(p, 'Tous les micros')
		for (const p of this.info.persons) if (p.hasEar) all[`alldeaf_${p.id}`] = deaf(p, 'Toutes les sourdines')
		return { ...all, ...out }
	}
}

runEntrypoint(WingSpeakInstance, [])
