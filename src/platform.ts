import type {
  API,
  DynamicPlatformPlugin,
  Logger,
  MatterAPI,
  MatterAccessory,
  PlatformAccessory,
} from 'homebridge';
import { ChargerMatterOutlet, matterChargerUuid } from './matter-charger.js';
import { ChargeCoreWssServer } from './wss-server.js';
import { DEVICE_NAME, PLATFORM_NAME, PLUGIN_NAME } from './settings.js';
import type { ChargeCoreConfig, ChargerContext, ChargerTelemetry } from './types.js';

export class ChargeCorePlatform implements DynamicPlatformPlugin {
  private readonly cachedChargers = new Map<string, { displayName: string; outlet?: MatterAccessory }>();
  private readonly invalidMatterAccessories: MatterAccessory[] = [];
  private readonly matterChargers = new Map<string, ChargerMatterOutlet>();
  private readonly server: ChargeCoreWssServer;
  private staleTimer?: NodeJS.Timeout;

  constructor(
    private readonly log: Logger,
    private readonly config: ChargeCoreConfig,
    private readonly api: API,
  ) {
    this.server = new ChargeCoreWssServer(config, log);

    this.server.on('telemetry', telemetry => {
      try {
        this.handleTelemetry(telemetry);
      } catch (error) {
        this.logFailure(`Unable to process telemetry from charger ${telemetry.chargerId}`, error);
      }
    });
    this.api.on('didFinishLaunching', () => {
      this.start().catch(error => this.logFailure('Unable to start ChargeCore', error));
    });
    this.api.on('shutdown', () => void this.shutdown());
  }

  configureAccessory(accessory: PlatformAccessory): void {
    // Retire HAP accessories from dual-transport releases.
    const chargerId = accessory.context.chargerId;
    if (chargerId && !this.cachedChargers.has(chargerId)) {
      this.cachedChargers.set(chargerId, { displayName: DEVICE_NAME });
    }
    this.api.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, [accessory]);
  }

  configureMatterAccessory(accessory: MatterAccessory): void {
    const chargerId = (accessory.context as Partial<ChargerContext>).chargerId;
    if (chargerId && this.api.matter && accessory.UUID === matterChargerUuid(this.api.matter, chargerId)) {
      this.cachedChargers.set(chargerId, { displayName: accessory.displayName, outlet: accessory });
      return;
    }
    // Replace cached EVSE endpoints even before their chargers reconnect.
    if (chargerId && !this.cachedChargers.get(chargerId)?.outlet) {
      this.cachedChargers.set(chargerId, { displayName: accessory.displayName });
    }
    this.invalidMatterAccessories.push(accessory);
  }

  private async start(): Promise<void> {
    try {
      await this.startMatter();
    } catch (error) {
      this.logFailure('Unable to start ChargeCore Matter chargers', error);
    }

    try {
      await this.server.start();
      const checkEveryMs = Math.min((this.config.offlineAfterSeconds ?? 90) * 500, 30_000);
      this.staleTimer = setInterval(() => this.markStaleChargers(), Math.max(checkEveryMs, 1_000));
      this.staleTimer.unref();
    } catch (error) {
      this.log.error(`Unable to start ChargeCore: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private get matter(): MatterAPI | undefined {
    return this.api.isMatterEnabled?.() ? this.api.matter : undefined;
  }

  private async startMatter(): Promise<void> {
    const matter = this.matter;
    if (!matter) {
      this.log.warn('Enable Matter on the ChargeCore bridge to expose charger outlets. OCPP will continue running.');
      return;
    }

    if (this.invalidMatterAccessories.length > 0) {
      this.log.warn(`Removing ${this.invalidMatterAccessories.length} outdated cached Matter accessories`);
      try {
        await matter.unregisterPlatformAccessories(PLUGIN_NAME, PLATFORM_NAME, this.invalidMatterAccessories);
      } catch (error) {
        this.log.warn(`Unable to remove Matter accessories: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    await Promise.all([...this.cachedChargers].map(([chargerId, { displayName, outlet }]) =>
      this.addMatterCharger(matter, chargerId, displayName, outlet)));
    this.cachedChargers.clear();
  }

  private addMatterCharger(matter: MatterAPI, chargerId: string, displayName: string, cached?: MatterAccessory): Promise<void> {
    const charger = new ChargerMatterOutlet(
      matter,
      this.log,
      chargerId,
      displayName,
      (id, charging) => this.server.setCharging(id, charging),
      cached,
    );
    this.matterChargers.set(chargerId, charger);
    return charger.register(this.cachedChargers.has(chargerId));
  }

  /** Logs with the stack so a failure shows up in the Homebridge log instead of ending the bridge silently. */
  private logFailure(message: string, error: unknown): void {
    this.log.error(`${message}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}`);
  }

  private async shutdown(): Promise<void> {
    if (this.staleTimer) clearInterval(this.staleTimer);
    try {
      await this.server.stop();
    } catch (error) {
      this.log.warn(`Error while stopping ChargeCore: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private handleTelemetry(telemetry: ChargerTelemetry): void {
    const displayName = telemetry.name?.trim().slice(0, 64) || `EV Charger ${telemetry.chargerId}`;
    const matter = this.matter;
    if (!matter) return;
    const charger = this.matterChargers.get(telemetry.chargerId);
    if (!charger) {
      void this.addMatterCharger(matter, telemetry.chargerId, displayName);
      this.log.info(`Added Matter outlet for charger ${telemetry.chargerId}`);
    } else if (charger.accessory.displayName !== displayName) {
      charger.rename(displayName);
    }
    this.matterChargers.get(telemetry.chargerId)?.update(telemetry);
  }

  private markStaleChargers(): void {
    const offlineAfterMs = (this.config.offlineAfterSeconds ?? 90) * 1_000;
    const now = Date.now();
    for (const charger of this.matterChargers.values()) charger.markOfflineIfStale(now, offlineAfterMs);
  }
}
