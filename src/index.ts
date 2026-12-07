import { type PluginContext } from "@lmstudio/sdk";
import {
  DEFAULT_BASE_URL,
  fetchModelOptions,
  fetchServerStatus,
  formatServerStatus,
  globalConfigSchematics,
  makeConfigSchematics,
} from "./config";
import { generate } from "./generator";

export async function main(context: PluginContext) {
  // Discover Basalt models + server status (context length, slots) at startup.
  // (If the user points baseUrl elsewhere in the global config, the
  // 'custom' option still works; 'auto' always follows the server.)
  const [discovered, status] = await Promise.all([
    fetchModelOptions(DEFAULT_BASE_URL),
    fetchServerStatus(DEFAULT_BASE_URL),
  ]);
  const cfgSchematics = makeConfigSchematics(discovered, formatServerStatus(status));

  context.withConfigSchematics(cfgSchematics);
  context.withGlobalConfigSchematics(globalConfigSchematics);
  context.withGenerator((ctl, chat) => generate(ctl, chat, cfgSchematics));
}
