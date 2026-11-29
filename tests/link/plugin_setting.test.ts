import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { KEEL_PLUGIN_ID, keelPluginSetting } from "../../lib/link/settings_json.ts"

describe("keelPluginSetting", () => {
  it("returns the value settings hold for the keel plugin id", () => {
    assert.equal(keelPluginSetting({ enabledPlugins: { "keel@keel": true } }), true)
    assert.equal(keelPluginSetting({ enabledPlugins: { "keel@keel": false } }), false)
  })

  it("returns undefined when the keel plugin is not listed", () => {
    assert.equal(keelPluginSetting({ enabledPlugins: { "other@market": true } }), undefined)
    assert.equal(keelPluginSetting({}), undefined)
  })

  it("returns undefined when enabledPlugins is not an object", () => {
    assert.equal(keelPluginSetting({ enabledPlugins: ["keel@keel"] }), undefined)
    assert.equal(keelPluginSetting({ enabledPlugins: "keel@keel" }), undefined)
  })

  it("names the plugin keel installs as", () => {
    assert.equal(KEEL_PLUGIN_ID, "keel@keel")
  })
})
