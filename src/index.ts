import { type PluginContext } from "@lmstudio/sdk";
import {
  DEFAULT_BASE_URL,
  fetchModelOptions,
  globalConfigSchematics,
  makeConfigSchematics,
} from "./config";
import { generate } from "./generator";

export async function main(context: PluginContext) {
  // Discover Basalt models from the default server URL at startup.
  // (If the user points baseUrl elsewhere in the global config, the
  // 'custom' option still works; 'auto' always follows the server.)
  const discovered = await fetchModelOptions(DEFAULT_BASE_URL);
  const cfgSchematics = makeConfigSchematics(discovered);

  context.withConfigSchematics(cfgSchematics);
  context.withGlobalConfigSchematics(globalConfigSchematics);
  context.withGenerator((ctl, chat) => generate(ctl, chat, cfgSchematics));
}
