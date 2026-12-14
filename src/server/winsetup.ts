import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SystemCheck } from '../shared/types.ts';

// What Windows may need for a show, checked when WingSpeak starts and fixed from the launcher in
// one click (a single administrator prompt):
// - the firewall lets participants reach the interface (an inbound rule for its TCP port), and no
//   rule left by a refused firewall alert blocks WingSpeak.exe;
// - the console's network card is not put to sleep by Windows, nor slowed by Ethernet power saving
//   (EEE, "Green Ethernet"), which can drop or delay the link to the desk.
// Talking to the console needs nothing: WingSpeak only connects out (TCP 2222, UDP 2223/10023/10024)
// and Windows lets the answers in.
// Reading needs no rights; PowerShell's NetSecurity and NetAdapter modules do the work.

/** The rule WingSpeak creates (its name never changes: it is found and replaced, never doubled). */
export const RULE_NAME = 'WingSpeak-Interface';
/** Power saving settings of network cards, by their registry keyword (the same on every Windows language). */
const SAVING_KEYWORDS = ['*EEE', 'EEELinkAdvertisement', 'AdvancedEEE', 'EnableGreenEthernet', 'GreenEthernet', 'PowerSavingMode', '*SelectiveSuspend'];

export interface CheckContext {
  /** The interface's TCP port. */
  port: number;
  /** WingSpeak.exe when installed ('' while developing: no program rules then). */
  exe: string;
  /** The network card of the console (its Windows name), or '' when not known. */
  nic: string;
}

/** What the check script reads, as PowerShell gives it. */
export interface RawSystem {
  profiles?: { name: string; enabled: string }[];
  categories?: string[];
  rule?: { enabled: string; action: string; direction: string; profile: string; port: string } | null;
  exeRules?: { action: string; enabled: string; profile: string; name: string }[];
  /** `value` empty: nothing set for this card, the driver's `default` applies. */
  nic?: { status: string; description: string; power: string; saving: { keyword: string; name: string; value: string; default?: string }[] } | null;
}

/** Single-quoted PowerShell text. */
export function psQuote(s: string): string {
  return `'${s.replace(/'/g, "''")}'`;
}

export function checkScript(ctx: CheckContext): string {
  return `
$ErrorActionPreference = 'SilentlyContinue'
$o = [ordered]@{}
$o.profiles = @(Get-NetFirewallProfile | ForEach-Object { @{ name = "$($_.Name)"; enabled = "$($_.Enabled)" } })
$o.categories = @(Get-NetConnectionProfile | ForEach-Object { "$($_.NetworkCategory)" })
$r = Get-NetFirewallRule -Name ${psQuote(RULE_NAME)}
$o.rule = $null
if ($r) { $o.rule = @{ enabled = "$($r.Enabled)"; action = "$($r.Action)"; direction = "$($r.Direction)"; profile = "$($r.Profile)"; port = "$(($r | Get-NetFirewallPortFilter).LocalPort)" } }
$exe = ${psQuote(ctx.exe)}
$o.exeRules = @()
if ($exe) { $o.exeRules = @(Get-NetFirewallApplicationFilter -Program $exe | Get-NetFirewallRule | Where-Object { "$($_.Direction)" -eq 'Inbound' } | ForEach-Object { @{ name = "$($_.DisplayName)"; action = "$($_.Action)"; enabled = "$($_.Enabled)"; profile = "$($_.Profile)" } }) }
$nic = ${psQuote(ctx.nic)}
$o.nic = $null
if ($nic) {
  $a = Get-NetAdapter -Name $nic
  if ($a) {
    $pm = Get-NetAdapterPowerManagement -Name $nic
    $kw = @(${SAVING_KEYWORDS.map(psQuote).join(', ')})
    $sv = @(Get-NetAdapterAdvancedProperty -Name $nic | Where-Object { $kw -contains $_.RegistryKeyword } | ForEach-Object { @{ keyword = "$($_.RegistryKeyword)"; name = "$($_.DisplayName)"; value = "$($_.RegistryValue)"; default = "$($_.DefaultRegistryValue)" } })
    $o.nic = @{ status = "$($a.Status)"; description = "$($a.InterfaceDescription)"; power = "$($pm.AllowComputerToTurnOffDevice)"; saving = $sv }
  }
}
$o | ConvertTo-Json -Depth 5 -Compress
`;
}

/** Windows' network categories as firewall profiles. */
const PROFILE_OF: Record<string, string> = { Public: 'Public', Private: 'Private', DomainAuthenticated: 'Domain' };

/** A rule's profile ("Any", "Domain, Private", "Public"…) covers every one of these. */
function covers(profile: string, needed: string[]): boolean {
  if (/any/i.test(profile) || profile === '0') return true;
  const have = profile.split(/[,\s]+/).filter(Boolean);
  return needed.every((p) => have.includes(p));
}

/**
 * A saving setting that is on: "1" in practice (Intel's EEE also says 1, Realtek's Green Ethernet 1).
 * Nothing set for the card: the driver's default counts (Realtek: Green Ethernet on by default).
 */
const savingOn = (x: { value: string; default?: string }) => /^\{?\s*1\s*\}?$/.test((x.value.trim() || x.default || '').trim());

/** What the launcher shows, from what the script read. */
export function evaluate(raw: RawSystem, ctx: CheckContext): SystemCheck[] {
  const out: SystemCheck[] = [];
  // Firewall: on for the profiles of the networks this PC is on.
  const active = [...new Set((raw.categories ?? []).map((c) => PROFILE_OF[c]).filter((p): p is string => !!p))];
  const on = (raw.profiles ?? []).filter((p) => /true|1/i.test(p.enabled)).map((p) => p.name);
  const guarded = active.length ? active.filter((p) => on.includes(p)) : on;
  const blocks = (raw.exeRules ?? []).filter((r) => /block/i.test(r.action) && /true|1/i.test(r.enabled));
  if (ctx.exe) {
    out.push(blocks.length
      ? { id: 'firewallBlock', ok: false, fixable: true, label: 'Pare-feu : WingSpeak bloqué',
        detail: `${blocks.length} règle${blocks.length > 1 ? 's' : ''} du pare-feu bloque${blocks.length > 1 ? 'nt' : ''} WingSpeak.exe (une alerte du pare-feu refusée ou fermée) : les participants ne peuvent pas se connecter.` }
      : { id: 'firewallBlock', ok: true, fixable: false, label: 'Pare-feu : WingSpeak autorisé', detail: 'Aucune règle ne bloque WingSpeak.exe.' });
  }
  const r = raw.rule;
  const ruleOk = !!r && /true|1/i.test(r.enabled) && /allow/i.test(r.action) && /inbound/i.test(r.direction)
    && r.port.split(/[,\s]+/).includes(String(ctx.port)) && covers(r.profile, guarded);
  const exeOk = (raw.exeRules ?? []).some((x) => /allow/i.test(x.action) && /true|1/i.test(x.enabled) && covers(x.profile, guarded));
  const open = !guarded.length || ruleOk || exeOk;
  out.push(open
    ? { id: 'firewall', ok: true, fixable: false, label: `Pare-feu : port ${ctx.port} ouvert`,
      detail: !guarded.length ? 'Le pare-feu de Windows est désactivé sur ce réseau.' : 'Les téléphones et PC des participants peuvent ouvrir l’interface.' }
    : { id: 'firewall', ok: false, fixable: true, label: `Pare-feu : port ${ctx.port} fermé`,
      detail: r ? `La règle WingSpeak ne correspond plus (port ${r.port || '?'}) : à mettre à jour.` : 'Les participants risquent de ne pas pouvoir ouvrir l’interface depuis leur téléphone ou leur PC.' });

  // The console's network card.
  if (!ctx.nic) {
    out.push({ id: 'nic', ok: null, fixable: false, label: 'Carte réseau de la console',
      detail: 'Indiquez l’IP de la console (ou choisissez la carte réseau) pour vérifier ses réglages d’énergie.' });
    return out;
  }
  const nic = raw.nic;
  if (!nic) {
    out.push({ id: 'nic', ok: null, fixable: false, label: `Carte réseau « ${ctx.nic} »`, detail: 'Réglages illisibles (carte virtuelle ou débranchée).' });
    return out;
  }
  if (/enabled/i.test(nic.power)) {
    out.push({ id: 'nicPower', ok: false, fixable: true, label: 'Carte réseau : mise en veille par Windows',
      detail: `Windows peut éteindre « ${ctx.nic} » pour économiser l’énergie : la console décroche après une inactivité ou une veille. La carte redémarre quelques secondes pendant la correction.` });
  } else if (/disabled|unsupported/i.test(nic.power)) {
    out.push({ id: 'nicPower', ok: true, fixable: false, label: 'Carte réseau : toujours alimentée', detail: `Windows n’éteint pas « ${ctx.nic} ».` });
  } else {
    out.push({ id: 'nicPower', ok: null, fixable: false, label: 'Carte réseau : alimentation', detail: `Réglage d’énergie de « ${ctx.nic} » illisible.` });
  }
  const saving = nic.saving.filter(savingOn);
  out.push(saving.length
    ? { id: 'nicSaving', ok: false, fixable: true, label: 'Carte réseau : économie d’énergie Ethernet',
      detail: `${saving.map((x) => x.name || x.keyword).join(', ')} : la liaison avec la console peut ralentir ou décrocher. La carte redémarre quelques secondes pendant la correction.` }
    : { id: 'nicSaving', ok: true, fixable: false, label: 'Carte réseau : pleine vitesse', detail: 'Pas d’économie d’énergie Ethernet active.' });
  return out;
}

/**
 * The script that fixes what is wrong, run as administrator: the interface's rule (made again for
 * the current port, every network profile), the rules blocking WingSpeak.exe switched off (not
 * deleted), the card's power saving off. Writes what it did to `result`.
 */
export function fixScript(checks: SystemCheck[], ctx: CheckContext, raw: RawSystem, result: string): string {
  const bad = new Set(checks.filter((c) => c.ok === false && c.fixable).map((c) => c.id));
  const lines = [`$ErrorActionPreference = 'Stop'`, `$done = @()`];
  const step = (name: string, body: string) =>
    lines.push(`try {\n${body}\n$done += ${psQuote(`ok:${name}`)} } catch { $done += (${psQuote(`err:${name}:`)} + $_.Exception.Message) }`);
  if (bad.has('firewall')) {
    step('firewall', [
      `Remove-NetFirewallRule -Name ${psQuote(RULE_NAME)} -ErrorAction SilentlyContinue`,
      `New-NetFirewallRule -Name ${psQuote(RULE_NAME)} -DisplayName 'WingSpeak (interface des participants)' -Description 'Laisse les téléphones et PC des participants ouvrir l''interface WingSpeak.' -Direction Inbound -Action Allow -Protocol TCP -LocalPort ${ctx.port} -Profile Any | Out-Null`,
    ].join('\n'));
  }
  if (bad.has('firewallBlock') && ctx.exe) {
    step('firewallBlock', `Get-NetFirewallApplicationFilter -Program ${psQuote(ctx.exe)} | Get-NetFirewallRule | Where-Object { "$($_.Direction)" -eq 'Inbound' -and "$($_.Action)" -eq 'Block' } | Disable-NetFirewallRule`);
  }
  const nic = psQuote(ctx.nic);
  // The card's own registry key (its advanced settings and PnPCapabilities live there).
  const cardKey = [
    `$a = Get-NetAdapter -Name ${nic}`,
    `$k = Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e972-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue | Where-Object { (Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue).NetCfgInstanceId -eq $a.InterfaceGuid } | Select-Object -First 1`,
    `if (-not $k) { throw 'réglages de la carte introuvables' }`,
  ];
  if (bad.has('nicPower') && ctx.nic) {
    // "Allow the computer to turn off this device" has no Set- cmdlet: PnPCapabilities = 24 in the
    // card's class key (Microsoft's documented way; what Get-NetAdapterPowerManagement reads back),
    // and the Device Manager box (MSPower_DeviceEnable) unticked too. Taken when the card restarts.
    step('nicPower', [
      ...cardKey,
      `Set-ItemProperty -Path $k.PSPath -Name PnPCapabilities -Value 24 -Type DWord`,
      `Get-CimInstance -Namespace root\\wmi -ClassName MSPower_DeviceEnable -ErrorAction SilentlyContinue | Where-Object { $_.InstanceName -like "$($a.PnPDeviceID)*" } | Set-CimInstance -Property @{ Enable = $false } -ErrorAction SilentlyContinue`,
    ].join('\n'));
  }
  if (bad.has('nicSaving') && ctx.nic) {
    const kws = (raw.nic?.saving ?? []).filter(savingOn).map((x) => x.keyword);
    // A setting with no value of its own (the driver's default runs) cannot be Set- by the cmdlet
    // ("object not found"): it is written in the card's key, as Windows itself stores it (text).
    step('nicSaving', [
      ...cardKey,
      ...kws.map((k) => `try { Set-NetAdapterAdvancedProperty -Name ${nic} -RegistryKeyword ${psQuote(k)} -RegistryValue 0 -NoRestart } catch { Set-ItemProperty -Path $k.PSPath -Name ${psQuote(k)} -Value '0' -Type String }`),
    ].join('\n'));
  }
  // One restart of the card for both: a few seconds without the console.
  if ((bad.has('nicPower') || bad.has('nicSaving')) && ctx.nic) step('nicRestart', `Restart-NetAdapter -Name ${nic}`);
  lines.push(`$done | ConvertTo-Json -Compress | Set-Content -Encoding UTF8 -Path ${psQuote(result)}`);
  return lines.join('\n');
}

function powershell(args: string[], timeoutMs: number): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { windowsHide: true });
    let out = '';
    let err = '';
    p.stdout.on('data', (d: Buffer) => (out += d.toString('utf8')));
    p.stderr.on('data', (d: Buffer) => (err += d.toString('utf8')));
    const timer = setTimeout(() => p.kill(), timeoutMs);
    p.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: err || e.message });
    });
    p.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? -1, out, err });
    });
  });
}

/** PowerShell reads a script given as Base64 UTF-16 whatever the console's code page. */
const encoded = (script: string) => ['-EncodedCommand', Buffer.from(`[Console]::OutputEncoding = [Text.Encoding]::UTF8\n${script}`, 'utf16le').toString('base64')];

/** Reads the state of Windows (a couple of seconds: PowerShell loads its modules). */
export async function readSystem(ctx: CheckContext): Promise<RawSystem | null> {
  const r = await powershell(encoded(checkScript(ctx)), 30_000);
  const json = r.out.trim().split(/\r?\n/).pop() ?? '';
  try {
    return JSON.parse(json) as RawSystem;
  } catch {
    return null;
  }
}

/**
 * Runs the fixes as administrator (Windows asks the user once). Resolves with what was done, or with
 * an error when the user said no to the prompt.
 */
export async function runFixes(script: string): Promise<{ done: string[]; error: string | null }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wingspeak-'));
  const file = path.join(dir, 'fix.ps1');
  const result = path.join(dir, 'result.json');
  // A BOM, so that Windows PowerShell reads the accents of the rule's name as UTF-8.
  fs.writeFileSync(file, '\uFEFF' + script.replaceAll(psQuote(RESULT_PLACEHOLDER), psQuote(result)), 'utf8');
  try {
    const elevate = `Start-Process -FilePath powershell.exe -Verb RunAs -Wait -WindowStyle Hidden -ArgumentList '-NoProfile','-ExecutionPolicy','Bypass','-File',${psQuote(`"${file}"`)}`;
    const r = await powershell(encoded(elevate), 120_000);
    if (!fs.existsSync(result)) return { done: [], error: r.code === 0 ? 'Les corrections n’ont pas abouti' : 'Autorisation administrateur refusée' };
    const parsed = JSON.parse(fs.readFileSync(result, 'utf8').replace(/^﻿/, '')) as string | string[];
    return { done: Array.isArray(parsed) ? parsed : [parsed], error: null };
  } catch (e) {
    return { done: [], error: e instanceof Error ? e.message : String(e) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** The fix script's result file, filled in by runFixes. */
export const RESULT_PLACEHOLDER = '{RESULT}';
