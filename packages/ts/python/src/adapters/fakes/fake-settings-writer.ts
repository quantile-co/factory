// A SettingsWriter for tests: each setting's value in memory, by its name.
import type { SettingsWriter } from "../../services/settings-writer.ts";
import {
  type Setting,
  settingName,
  type SettingValue,
} from "../../types/setting.ts";

export class FakeSettingsWriter implements SettingsWriter {
  /** What the files hold now, by setting name. */
  readonly values = new Map<string, SettingValue>();
  /** The name of each setting written, in order. */
  readonly written: string[] = [];

  outdated(settings: readonly Setting[]): Setting[] {
    return settings.filter(
      (setting) =>
        JSON.stringify(this.values.get(settingName(setting))) !==
        JSON.stringify(setting.value),
    );
  }

  write(settings: readonly Setting[]): void {
    for (const setting of settings) {
      this.values.set(settingName(setting), setting.value);
      this.written.push(settingName(setting));
    }
  }
}
