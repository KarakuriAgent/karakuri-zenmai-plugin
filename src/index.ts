import { type KarakuriPlugin, SETTINGS_PAGE_ID } from "@karakuri/plugin-sdk";
import { Engine } from "./engine.js";
import { mainPage, settingsPage } from "./pages.js";
import { Store } from "./store.js";
import { createToolDriver } from "./tools.js";

let engine: Engine | undefined;
let unsubscribe: (() => void) | undefined;

const plugin: KarakuriPlugin = {
  setup(ctx) {
    engine = new Engine({ store: new Store(ctx.storage.resolvePath("zenmai.db")), logger: ctx.logger });
    ctx.registerToolDriver(createToolDriver(() => engine));
    ctx.registerPage("zenmai", mainPage(() => engine));
    ctx.registerPage(SETTINGS_PAGE_ID, settingsPage(() => engine));
    ctx.logger.info("zenmai registered");
  },

  start(rt) {
    const e = engine;
    if (!e) return;
    unsubscribe = rt.events.subscribe((ev) => e.onEvent(ev));
    e.start({
      history: (botId, q) => rt.bots.history(botId, q),
      generate: (i) => rt.models.generate(i),
      deliver: (i) => rt.bots.deliverEvent(i),
      bots: () => rt.bots.list(),
      models: () => rt.models.list(),
    });
  },

  stop() {
    unsubscribe?.();
    unsubscribe = undefined;
    const e = engine;
    engine = undefined;
    e?.stop();
    e?.store.close();
  },
};

export default plugin;
