// What Windows needs for a show: the verdicts from what PowerShell reads, the fix script, and a real
// read of this PC (read only: nothing is changed).
import { describe, expect, test } from 'bun:test';
import { RULE_NAME, checkScript, evaluate, fixScript, psQuote, readSystem, type RawSystem } from '../src/server/winsetup.ts';

const ctx = { port: 7300, exe: 'C:\\Users\\Régie\\AppData\\Local\\Programs\\WingSpeak\\WingSpeak.exe', nic: 'Ethernet 2' };
const firewallOn = [{ name: 'Domain', enabled: 'True' }, { name: 'Private', enabled: 'True' }, { name: 'Public', enabled: 'True' }];
const byId = (raw: RawSystem, c = ctx) => Object.fromEntries(evaluate(raw, c).map((x) => [x.id, x]));

describe('Windows checks', () => {
  test('a fresh PC on a public network: port closed, a refused alert blocking the exe, card power saving on', () => {
    const raw: RawSystem = {
      profiles: firewallOn, categories: ['Public'], rule: null,
      exeRules: [{ name: 'wingspeak.exe', action: 'Block', enabled: 'True', profile: 'Public' }],
      nic: { status: 'Up', description: 'Realtek PCIe GbE', power: 'Enabled', saving: [
        { keyword: '*EEE', name: 'Ethernet à économie d’énergie', value: '1' },
        { keyword: 'EnableGreenEthernet', name: 'Ethernet vert', value: '0' },
        // Nothing set for the card: the driver's default (on) is what runs.
        { keyword: 'PowerSavingMode', name: 'Power Saving Mode', value: '', default: '1' },
        { keyword: 'AdvancedEEE', name: 'Advanced EEE', value: '', default: '0' },
      ] },
    };
    const c = byId(raw);
    expect(c.firewall!.ok).toBe(false);
    expect(c.firewallBlock!.ok).toBe(false);
    expect(c.nicPower!.ok).toBe(false);
    expect(c.nicSaving!.ok).toBe(false);
    expect(c.nicSaving!.detail).toContain('Ethernet à économie d’énergie');
    expect(c.nicSaving!.detail).not.toContain('Ethernet vert');

    const script = fixScript(evaluate(raw, ctx), ctx, raw, 'C:\\T\\r.json');
    expect(script).toContain(`New-NetFirewallRule -Name '${RULE_NAME}'`);
    expect(script).toContain('-LocalPort 7300 -Profile Any');
    expect(script).toContain("Disable-NetFirewallRule");
    expect(script).toContain("-Name PnPCapabilities -Value 24 -Type DWord");
    expect(script.match(/Restart-NetAdapter/g)!.length).toBe(1);
    expect(script).toContain("-RegistryKeyword '*EEE' -RegistryValue 0 -NoRestart");
    expect(script).not.toContain('EnableGreenEthernet');
    expect(script).toContain("-RegistryKeyword 'PowerSavingMode' -RegistryValue 0");
    expect(script).not.toContain('AdvancedEEE');
    expect(c.nicSaving!.detail).toContain('Power Saving Mode');
    expect(script).toContain("Restart-NetAdapter -Name 'Ethernet 2'");
    expect(script).toContain("-Path 'C:\\T\\r.json'");
  });

  test('all good: our rule on the right port, nothing blocking, the card left alone', () => {
    const raw: RawSystem = {
      profiles: firewallOn, categories: ['Private', 'DomainAuthenticated'],
      rule: { enabled: 'True', action: 'Allow', direction: 'Inbound', profile: 'Any', port: '7300' },
      exeRules: [], nic: { status: 'Up', description: 'Intel', power: 'Disabled', saving: [{ keyword: 'EEELinkAdvertisement', name: 'EEE', value: '0' }] },
    };
    expect(evaluate(raw, ctx).every((x) => x.ok === true)).toBe(true);
    expect(fixScript(evaluate(raw, ctx), ctx, raw, 'r')).not.toContain('NetAdapter');
  });

  test('the rule on an old port is stale; a firewall off or an exe rule allowing every profile is enough', () => {
    const stale: RawSystem = { profiles: firewallOn, categories: ['Private'], rule: { enabled: 'True', action: 'Allow', direction: 'Inbound', profile: 'Any', port: '8080' } };
    expect(byId(stale).firewall!.ok).toBe(false);
    expect(byId(stale).firewall!.detail).toContain('8080');
    const off: RawSystem = { profiles: firewallOn.map((p) => ({ ...p, enabled: p.name === 'Public' ? 'True' : 'False' })), categories: ['Private'] };
    expect(byId(off).firewall!.ok).toBe(true);
    const exe: RawSystem = { profiles: firewallOn, categories: ['Public'], exeRules: [{ name: 'WingSpeak', action: 'Allow', enabled: 'True', profile: 'Private, Public' }] };
    expect(byId(exe).firewall!.ok).toBe(true);
    const narrow: RawSystem = { profiles: firewallOn, categories: ['Public'], exeRules: [{ name: 'WingSpeak', action: 'Allow', enabled: 'True', profile: 'Private' }] };
    expect(byId(narrow).firewall!.ok).toBe(false);
  });

  test('no card known: said, not guessed; while developing, no program rules', () => {
    const c = byId({ profiles: firewallOn, categories: ['Private'] }, { port: 7300, exe: '', nic: '' });
    expect(c.nic!.ok).toBe(null);
    expect(c.firewallBlock).toBeUndefined();
  });

  test('quotes for PowerShell', () => {
    expect(psQuote("L'Ethernet")).toBe("'L''Ethernet'");
    expect(checkScript({ port: 1, exe: "C:\\a'b.exe", nic: '' })).toContain("$exe = 'C:\\a''b.exe'");
  });
});

test.if(process.platform === 'win32')('reads this PC without changing anything', async () => {
  const raw = await readSystem({ port: 7300, exe: '', nic: 'Ethernet' });
  expect(raw).not.toBeNull();
  expect(raw!.profiles!.length).toBeGreaterThan(0);
  const checks = evaluate(raw!, { port: 7300, exe: '', nic: 'Ethernet' });
  expect(checks.find((c) => c.id === 'firewall')).toBeDefined();
  console.log(checks.map((c) => `${c.ok} ${c.label}`).join('\n'));
}, 40_000);
