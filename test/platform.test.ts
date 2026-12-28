import type { MatterAccessory } from 'homebridge';
import { afterEach, describe, expect, it } from 'vitest';
import { ChargeCorePlatform } from '../src/platform.js';
import { DEVICE_NAME, PLATFORM_NAME, PLUGIN_NAME } from '../src/settings.js';
import type { ChargeCoreConfig, ChargerTelemetry } from '../src/types.js';
import {
  asApi,
  createApi,
  createLogger,
  createMatterApi,
  flush,
  type FakeMatterApi,
} from './helpers.js';

const config: ChargeCoreConfig = { platform: 'ChargeCore', host: '127.0.0.1', port: 0 };

function telemetry(overrides: Partial<ChargerTelemetry> = {}): ChargerTelemetry {
  return {
    chargerId: 'garage',
    name: DEVICE_NAME,
    state: 'charging',
    charging: true,
    powerW: 7_400,
    energyKWh: 3.5,
    fault: false,
    receivedAt: Date.now(),
    ...overrides,
  };
}

describe('ChargeCorePlatform', () => {
  let api: ReturnType<typeof createApi> | undefined;

  afterEach(async () => {
    api?.emit('shutdown');
    await flush();
    api = undefined;
  });

  async function launch(matter?: FakeMatterApi, setup?: (platform: ChargeCorePlatform) => void) {
    api = createApi(matter);
    const platform = new ChargeCorePlatform(createLogger(), config, asApi(api));
    setup?.(platform);
    api.emit('didFinishLaunching');
    await flush();
    const emitTelemetry = (value: ChargerTelemetry) => (platform as any).server.emit('telemetry', value);
    return { api, platform, emitTelemetry };
  }

  it('registers only a Matter outlet for a newly discovered charger', async () => {
    const matter = createMatterApi();
    const { api, emitTelemetry } = await launch(matter);

    emitTelemetry(telemetry());
    await flush();

    expect(api.registerPlatformAccessories).not.toHaveBeenCalled();
    expect(matter.registerPlatformAccessories).toHaveBeenCalledWith(PLUGIN_NAME, PLATFORM_NAME, [
      expect.objectContaining({ UUID: matter.uuid.generate('garage:composed'), displayName: DEVICE_NAME }),
    ]);
    const uuid = matter.uuid.generate('garage:composed');
    expect(matter.updateAccessoryState).toHaveBeenCalledWith(uuid, 'electricalPowerMeasurement', {
      activePower: 7_400_000,
    }, 'outlet');
    expect(matter.updateAccessoryState).toHaveBeenCalledWith(uuid, 'electricalEnergyMeasurement', {
      cumulativeEnergyImported: { energy: 3_500_000 },
    }, 'outlet');

    emitTelemetry(telemetry({ powerW: 3_700 }));
    await flush();
    expect(matter.registerPlatformAccessories).toHaveBeenCalledTimes(1);
    expect(matter.updateAccessoryState).toHaveBeenCalledWith(uuid, 'electricalPowerMeasurement', {
      activePower: 3_700_000,
    }, 'outlet');
  });

  it('re-registers cached Matter chargers with handlers at launch', async () => {
    const matter = createMatterApi();
    const cached = {
      UUID: matter.uuid.generate('garage:composed'),
      displayName: DEVICE_NAME,
      context: { chargerId: 'garage' },
    } as unknown as MatterAccessory;
    const flatOutlet = {
      UUID: matter.uuid.generate('garage:matter'),
      displayName: DEVICE_NAME,
      context: { chargerId: 'garage' },
    } as unknown as MatterAccessory;
    const orphan = { UUID: 'orphan', displayName: 'Orphan', context: {} } as unknown as MatterAccessory;
    const evse = {
      UUID: matter.uuid.generate('garage:evse'),
      displayName: DEVICE_NAME,
      context: { chargerId: 'garage' },
    } as unknown as MatterAccessory;

    await launch(matter, platform => {
      platform.configureMatterAccessory(cached);
      platform.configureMatterAccessory(orphan);
      platform.configureMatterAccessory(evse);
      platform.configureMatterAccessory(flatOutlet);
    });

    expect(matter.unregisterPlatformAccessories).toHaveBeenCalledWith(PLUGIN_NAME, PLATFORM_NAME, [orphan, evse, flatOutlet]);
    expect(matter.registerPlatformAccessories).toHaveBeenCalledTimes(1);
    const [registered] = matter.registerPlatformAccessories.mock.calls[0]![2];
    expect(registered).toMatchObject({ UUID: cached.UUID, context: { chargerId: 'garage' } });
    expect(registered?.parts?.[0]?.handlers?.onOff?.on).toBeTypeOf('function');
  });

  it('replaces a cached EVSE with an outlet before telemetry arrives', async () => {
    const matter = createMatterApi();
    const evse = {
      UUID: matter.uuid.generate('garage:evse'),
      displayName: 'Garage',
      context: { chargerId: 'garage' },
    } as unknown as MatterAccessory;
    await launch(matter, platform => platform.configureMatterAccessory(evse));

    expect(matter.unregisterPlatformAccessories).toHaveBeenCalledWith(PLUGIN_NAME, PLATFORM_NAME, [evse]);
    expect(matter.updateAccessoryState).toHaveBeenCalledWith(
      matter.uuid.generate('garage:composed'), 'bridgedDeviceBasicInformation', { reachable: false }, undefined,
    );
    expect(matter.registerPlatformAccessories).toHaveBeenCalledWith(PLUGIN_NAME, PLATFORM_NAME, [
      expect.objectContaining({ UUID: matter.uuid.generate('garage:composed'), displayName: 'Garage' }),
    ]);
  });

  it('retires a cached HAP accessory and registers its Matter outlet', async () => {
    const matter = createMatterApi();
    const accessory = { context: { chargerId: 'garage' } };
    const { api } = await launch(matter, platform => platform.configureAccessory(accessory as never));

    expect(api.unregisterPlatformAccessories).toHaveBeenCalledWith(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
    expect(matter.registerPlatformAccessories).toHaveBeenCalledWith(PLUGIN_NAME, PLATFORM_NAME, [
      expect.objectContaining({ UUID: matter.uuid.generate('garage:composed') }),
    ]);
  });

  it('publishes no HAP accessories when Matter is disabled', async () => {
    const { api, emitTelemetry } = await launch();
    emitTelemetry(telemetry());
    await flush();
    expect(api.registerPlatformAccessories).not.toHaveBeenCalled();
  });
});
